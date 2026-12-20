// 作者：Lethe；创建日期：2026-12-12。
package app

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// schemaProbe 使用内存驱动确认切库与写入发生在同一连接，不访问真实数据库。
type schemaProbe struct {
	calls []string
	fail  bool
}

func (p *schemaProbe) Connect(context.Context) (driver.Conn, error) { return p, nil }
func (p *schemaProbe) Driver() driver.Driver                        { return p }
func (p *schemaProbe) Open(string) (driver.Conn, error)             { return p, nil }
func (p *schemaProbe) Prepare(string) (driver.Stmt, error) {
	return nil, errors.New("不支持预处理")
}
func (p *schemaProbe) Close() error              { return nil }
func (p *schemaProbe) Begin() (driver.Tx, error) { return nil, errors.New("不支持事务") }
func (p *schemaProbe) ExecContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Result, error) {
	p.calls = append(p.calls, query)
	if p.fail {
		return nil, errors.New("模拟切库失败")
	}
	return driver.RowsAffected(1), nil
}
func (p *schemaProbe) QueryContext(context.Context, string, []driver.NamedValue) (driver.Rows, error) {
	return &schemaExistsRow{}, nil
}

type schemaExistsRow struct{ done bool }

func (*schemaExistsRow) Columns() []string { return []string{"exists"} }
func (*schemaExistsRow) Close() error      { return nil }
func (r *schemaExistsRow) Next(values []driver.Value) error {
	if r.done {
		return io.EOF
	}
	r.done = true
	values[0] = true
	return nil
}
func TestBatchDatabaseExecuteSchema(t *testing.T) {
	for _, dialect := range []string{"mysql", "postgresql", "dm8"} {
		t.Run(dialect, func(t *testing.T) {
			probe := &schemaProbe{}
			db := sql.OpenDB(probe)
			defer db.Close()
			response := httptest.NewRecorder()
			databaseSQLResult(context.Background(), response, db, dialect, "", databaseSQLInput{Mode: "execute", Schema: "selected_schema", SQL: "UPDATE items SET value=1"})
			if response.Code != 200 || !strings.Contains(response.Body.String(), `"affected":1`) {
				t.Fatalf("execute 执行失败：%d %s", response.Code, response.Body.String())
			}

			if len(probe.calls) != 2 || !strings.Contains(probe.calls[0], map[string]string{"mysql": "USE", "dm8": "SET SCHEMA", "postgresql": "set_config"}[dialect]) || !strings.HasPrefix(probe.calls[1], "UPDATE") {
				t.Fatalf("执行顺序错误：%v", probe.calls)
			}
		})
	}
	probe := &schemaProbe{fail: true}
	db := sql.OpenDB(probe)
	defer db.Close()
	response := httptest.NewRecorder()
	databaseSQLResult(context.Background(), response, db, "mysql", "", databaseSQLInput{Mode: "execute", Schema: "missing", SQL: "UPDATE items SET value=1"})
	if response.Code == 200 || len(probe.calls) != 1 {
		t.Fatal("切库失败后不得继续写入")
	}

}
func TestBatchTransferFinite(t *testing.T) {
	for _, c := range []struct {
		bytes         int64
		elapsed, want float64
	}{{0, 0, 0}, {1, 0, 0}, {1, -1, 0}, {1, math.NaN(), 0}, {1, math.SmallestNonzeroFloat64, 0}, {-1, 1, 0}, {100, 2, 50}, {1, math.Inf(1), 0}} {
		got := transferSpeed(c.bytes, c.elapsed)
		if got != c.want {
			t.Fatalf("速度错误：%v", got)
		}
		if _, err := json.MarshalIndent(TransferProgress{BytesPerSecond: got}, "", "  "); err != nil {
			t.Fatal(err)
		}
	}
	a := testApp(t)
	id := newID()
	a.store.state.Tasks = []Task{{ID: id, Status: "running"}}
	for _, speed := range []float64{math.NaN(), math.Inf(1), math.Inf(-1)} {
		a.transferProgress(id, TransferProgress{BytesPerSecond: speed})
		if _, err := json.MarshalIndent(a.store.stateForDisk(), "", "  "); err != nil {
			t.Fatal(err)
		}
	}
}
func TestBatchTaskPersistenceFallback(t *testing.T) {
	for _, status := range []string{"queued", "running"} {
		t.Run(status, func(t *testing.T) {
			a := testApp(t)
			id := newID()
			a.store.state.Tasks = []Task{{ID: id, ServerID: "server", Kind: "site", Status: status, Created: time.Now()}}
			if err := a.store.saveLocked(); err != nil {
				t.Fatal(err)
			}
			wake := a.releaseSignalLocked("server")
			stateFile := filepath.Join(a.store.dir, "state.json")
			if err := os.Remove(stateFile); err != nil {
				t.Fatal(err)
			}
			if err := os.Mkdir(stateFile, 0700); err != nil {
				t.Fatal(err)
			}
			// 必须在状态保存失败时提前返回，不得到达 SSH 连接或远端脚本。
			a.runRelease(Server{}, a.store.state.Tasks[0], Artifact{}, Discovery{}, nil, nil)
			task := a.store.state.Tasks[0]
			if task.Status != "failed" || task.Finished == nil {
				t.Fatalf("任务未推进终态：%+v", task)
			}
			select {
			case <-wake:
			default:
				t.Fatal("未唤醒队列")
			}
			if err := os.Remove(stateFile); err != nil {
				t.Fatal(err)
			}
			if err := a.store.saveLocked(); err != nil {
				t.Fatal(err)
			}
		})
	}
	a := testApp(t)
	id := newID()
	a.store.state.Tasks = []Task{{ID: id, ServerID: "server", Kind: "site", Status: "running"}}
	// 日志无法加载时同样不能把终态退回 running。
	a.store.unloadedEvents = map[string]bool{id: true}
	path := a.store.taskEventPath(id)
	if err := os.MkdirAll(path, 0700); err != nil {
		t.Fatal(err)
	}
	wake := a.releaseSignalLocked("server")
	a.finish(id, "interrupted", "待人工核对")
	if a.store.state.Tasks[0].Status != "interrupted" || a.store.state.Tasks[0].Finished == nil {
		t.Fatal("日志失败导致任务滞留")
	}
	select {
	case <-wake:
	default:
		t.Fatal("终态兜底未通知队列")
	}
}
func TestBatchOutboundSSRF(t *testing.T) {
	t.Setenv("AUTOSHIP_ALLOW_PRIVATE_URLS", "")
	t.Setenv("AUTOSHIP_ALLOWED_URL_CIDRS", "")
	for _, ip := range []string{"127.0.0.1", "127.9.8.7", "::1", "::ffff:127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.1.1", "169.254.169.254", "fe80::1", "fc00::1", "0.0.0.0", "::", "224.0.0.1"} {
		if outboundIPAllowed(net.ParseIP(ip)) {
			t.Fatalf("危险地址被放行：%s", ip)
		}
	}
	if !outboundIPAllowed(net.ParseIP("8.8.8.8")) {
		t.Fatal("公网被拒绝")
	}
	sink := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(`{}`)) }))
	defer sink.Close()
	if _, err := aiRequest(context.Background(), sink.URL, "", nil); err == nil {
		t.Fatal("模型接口未拦截回环")
	}
	if _, err := aiBaseURL(sink.URL); err == nil {
		t.Fatal("模型配置未拦截回环")
	}
	if err := validNotification("webhook", NotificationConfig{Endpoint: sink.URL}); err == nil {
		t.Fatal("通知配置未拦截回环")
	}
	for _, host := range []string{"127.0.0.1:80", "localhost:80", "[::1]:80", "169.254.169.254:80"} {
		if conn, err := dialOutbound(context.Background(), "tcp", host); err == nil {
			conn.Close()
			t.Fatalf("拨号未拦截：%s", host)
		}
	}
	t.Setenv("AUTOSHIP_ALLOWED_URL_CIDRS", "invalid,127.0.0.1/32")
	if outboundIPAllowed(net.ParseIP("127.0.0.2")) {
		t.Fatal("白名单范围扩大")
	}
	if _, err := aiRequest(context.Background(), sink.URL, "", nil); err != nil {
		t.Fatal(err)
	}
	t.Setenv("AUTOSHIP_ALLOWED_URL_CIDRS", "")
	t.Setenv("AUTOSHIP_ALLOW_PRIVATE_URLS", "true")
	if _, err := aiRequest(context.Background(), sink.URL, "", nil); err != nil {
		t.Fatal(err)
	}
}
func TestBatchLoginCapacity(t *testing.T) {
	a := testApp(t)
	for i := 0; i < 1000; i++ {
		a.loginAttempt("same-source", fmt.Sprint(i))
	}
	if len(a.attempts) != loginAddressLimit+1 {
		t.Fatalf("限流来源继续新增账号键：%d", len(a.attempts))
	}
	a.attempts = make(map[string]attempt)
	now := time.Now()
	for i := 0; i < loginAttemptCapacity; i++ {
		a.attempts[fmt.Sprint(i)] = attempt{Since: now, Count: 1}
	}
	if !a.loginAttempt("new-source", "new-account") || len(a.attempts) > loginAttemptCapacity {
		t.Fatal("硬容量失效")
	}
	for key, item := range a.attempts {
		item.Since = now.Add(-loginWindow - time.Second)
		a.attempts[key] = item
	}
	if a.loginAttempt("new-source", "new-account") || len(a.attempts) != 2 {
		t.Fatal("过期容量未释放")
	}
}
