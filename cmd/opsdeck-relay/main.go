// 作者：Lethe；创建日期：2026-12-18。
// 云舵官方多中继池数据面代理：仅做端到端 TLS 密文透传（按 SNI 严格锁定官方域名），
// 不解密、不落盘，内置月度流量统计、90% 自动排空与控制面定时心跳。
package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

const relayVersion = "1.0.0"

type relayConfig struct {
	ControlURL     string
	NodeID         string
	Token          string
	ListenAddr     string
	AdvertiseHost  string
	Port           int
	TargetSNI      string
	UpstreamAddr   string
	MonthlyQuotaGB int64
	ResetDay       int
	StateFile      string
	HeartbeatEvery time.Duration
	MaxConns       int
}

type persistedQuota struct {
	PeriodKey string `json:"periodKey"`
	UsedBytes int64  `json:"usedBytes"`
}

type relayRuntime struct {
	cfg         relayConfig
	mu          sync.Mutex
	periodKey   string
	usedBytes   atomic.Int64
	activeConns atomic.Int64
	draining    atomic.Bool
	enabled     atomic.Bool
	quotaGB     atomic.Int64
	resetDay    atomic.Int64
}

func newRelayRuntime(cfg relayConfig, now time.Time) *relayRuntime {
	rt := &relayRuntime{
		cfg:       cfg,
		periodKey: computePeriodKey(now, cfg.ResetDay),
	}
	rt.enabled.Store(true)
	rt.quotaGB.Store(cfg.MonthlyQuotaGB)
	rt.resetDay.Store(int64(cfg.ResetDay))
	rt.loadState(now)
	rt.refreshDrainFlag()
	return rt
}

func computePeriodKey(now time.Time, resetDay int) string {
	if resetDay < 1 || resetDay > 28 {
		resetDay = 1
	}
	u := now.UTC()
	year, month, day := u.Year(), u.Month(), u.Day()
	if day < resetDay {
		month--
		if month < time.January {
			month = time.December
			year--
		}
	}
	return fmt.Sprintf("%04d-%02d-d%02d", year, int(month), resetDay)
}

func (rt *relayRuntime) loadState(now time.Time) {
	if rt.cfg.StateFile == "" {
		return
	}
	raw, err := os.ReadFile(rt.cfg.StateFile)
	if err != nil {
		return
	}
	var st persistedQuota
	if json.Unmarshal(raw, &st) != nil {
		return
	}
	cur := computePeriodKey(now, int(rt.resetDay.Load()))
	if st.PeriodKey == cur && st.UsedBytes > 0 {
		rt.usedBytes.Store(st.UsedBytes)
	}
}

func (rt *relayRuntime) saveState(now time.Time) {
	if rt.cfg.StateFile == "" {
		return
	}
	rt.rotatePeriodIfNeeded(now)
	rt.mu.Lock()
	pk := rt.periodKey
	rt.mu.Unlock()
	raw, err := json.Marshal(persistedQuota{
		PeriodKey: pk,
		UsedBytes: rt.usedBytes.Load(),
	})
	if err != nil {
		return
	}
	_ = os.MkdirAll(filepath.Dir(rt.cfg.StateFile), 0o755)
	tmp := rt.cfg.StateFile + ".tmp"
	if os.WriteFile(tmp, raw, 0o600) == nil {
		_ = os.Rename(tmp, rt.cfg.StateFile)
	}
}

func (rt *relayRuntime) rotatePeriodIfNeeded(now time.Time) {
	expected := computePeriodKey(now, int(rt.resetDay.Load()))
	rt.mu.Lock()
	if rt.periodKey != expected {
		rt.periodKey = expected
		rt.usedBytes.Store(0)
	}
	rt.mu.Unlock()
	rt.refreshDrainFlag()
}

func (rt *relayRuntime) addBytes(n int64) {
	if n <= 0 {
		return
	}
	rt.usedBytes.Add(n)
	rt.refreshDrainFlag()
}

func (rt *relayRuntime) refreshDrainFlag() {
	gb := rt.quotaGB.Load()
	if gb <= 0 {
		rt.draining.Store(false)
		return
	}
	quota := gb * 1024 * 1024 * 1024
	rt.draining.Store(float64(rt.usedBytes.Load()) >= float64(quota)*0.90)
}

func (rt *relayRuntime) canAcceptForward() bool {
	if !rt.enabled.Load() || rt.draining.Load() {
		return false
	}
	if rt.cfg.MaxConns > 0 && int(rt.activeConns.Load()) >= rt.cfg.MaxConns {
		return false
	}
	return true
}

// extractTLSClientHelloSNI 从 TLS ClientHello 原始记录中解析明文 SNI，不接触任何加密载荷。
func extractTLSClientHelloSNI(record []byte) (string, error) {
	// TLS Record Header: type(1)=0x16, version(2), length(2)
	if len(record) < 5 || record[0] != 0x16 {
		return "", errors.New("非 TLS 握手记录")
	}
	recLen := int(binary.BigEndian.Uint16(record[3:5]))
	if len(record) < 5+recLen {
		return "", errors.New("TLS 记录不完整")
	}
	hs := record[5 : 5+recLen]
	// Handshake Header: type(1)=0x01 (ClientHello), length(3)
	if len(hs) < 4 || hs[0] != 0x01 {
		return "", errors.New("非 TLS ClientHello")
	}
	hsLen := int(hs[1])<<16 | int(hs[2])<<8 | int(hs[3])
	if len(hs) < 4+hsLen {
		return "", errors.New("ClientHello 长度不完整")
	}
	body := hs[4 : 4+hsLen]
	// ClientVersion(2) + Random(32)
	if len(body) < 34 {
		return "", errors.New("ClientHello 过短")
	}
	pos := 34
	// SessionID
	if pos+1 > len(body) {
		return "", errors.New("缺少 SessionID")
	}
	sidLen := int(body[pos])
	pos += 1 + sidLen
	// CipherSuites
	if pos+2 > len(body) {
		return "", errors.New("缺少 CipherSuites")
	}
	csLen := int(binary.BigEndian.Uint16(body[pos : pos+2]))
	pos += 2 + csLen
	// CompressionMethods
	if pos+1 > len(body) {
		return "", errors.New("缺少 CompressionMethods")
	}
	cmLen := int(body[pos])
	pos += 1 + cmLen
	// Extensions
	if pos+2 > len(body) {
		return "", errors.New("缺少 TLS 扩展")
	}
	extTotal := int(binary.BigEndian.Uint16(body[pos : pos+2]))
	pos += 2
	if pos+extTotal > len(body) {
		return "", errors.New("TLS 扩展长度越界")
	}
	end := pos + extTotal
	for pos+4 <= end {
		extType := binary.BigEndian.Uint16(body[pos : pos+2])
		extLen := int(binary.BigEndian.Uint16(body[pos+2 : pos+4]))
		pos += 4
		if pos+extLen > end {
			return "", errors.New("扩展条目越界")
		}
		if extType == 0x0000 { // server_name
			ext := body[pos : pos+extLen]
			if len(ext) < 2 {
				return "", errors.New("SNI 列表过短")
			}
			listLen := int(binary.BigEndian.Uint16(ext[0:2]))
			if 2+listLen > len(ext) {
				return "", errors.New("SNI 列表越界")
			}
			cur := 2
			listEnd := 2 + listLen
			for cur+3 <= listEnd {
				nameType := ext[cur]
				nameLen := int(binary.BigEndian.Uint16(ext[cur+1 : cur+3]))
				cur += 3
				if cur+nameLen > listEnd {
					return "", errors.New("SNI 名称越界")
				}
				if nameType == 0x00 {
					return strings.ToLower(string(ext[cur : cur+nameLen])), nil
				}
				cur += nameLen
			}
		}
		pos += extLen
	}
	return "", errors.New("ClientHello 未携带 SNI")
}

func (rt *relayRuntime) handleConn(client net.Conn) {
	defer client.Close()
	_ = client.SetReadDeadline(time.Now().Add(5 * time.Second))

	header := make([]byte, 5)
	if _, err := io.ReadFull(client, header); err != nil {
		return
	}

	// 轻量 HTTP 探活：仅响应 GET /relay/ping，不暴露其他接口
	if bytes.HasPrefix(header, []byte("GET /")) {
		buf := make([]byte, 512)
		n, _ := client.Read(buf)
		firstLine := string(header) + string(buf[:n])
		if strings.HasPrefix(firstLine, "GET /relay/ping ") {
			body, _ := json.Marshal(map[string]any{
				"ok":          true,
				"version":     relayVersion,
				"enabled":     rt.enabled.Load(),
				"draining":    rt.draining.Load(),
				"activeConns": rt.activeConns.Load(),
			})
			resp := fmt.Sprintf("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s", len(body), body)
			_, _ = client.Write([]byte(resp))
		}
		return
	}

	// 仅放行 TLS ClientHello（0x16）
	if header[0] != 0x16 {
		return
	}
	recLen := int(binary.BigEndian.Uint16(header[3:5]))
	if recLen <= 0 || recLen > 16384 {
		return
	}
	record := make([]byte, 5+recLen)
	copy(record[:5], header)
	if _, err := io.ReadFull(client, record[5:]); err != nil {
		return
	}
	_ = client.SetReadDeadline(time.Time{})

	sni, err := extractTLSClientHelloSNI(record)
	if err != nil || !strings.EqualFold(sni, rt.cfg.TargetSNI) {
		return
	}
	if !rt.canAcceptForward() {
		return
	}

	upstream, err := net.DialTimeout("tcp", rt.cfg.UpstreamAddr, 8*time.Second)
	if err != nil {
		return
	}
	defer upstream.Close()

	rt.activeConns.Add(1)
	defer rt.activeConns.Add(-1)

	if _, err := upstream.Write(record); err != nil {
		return
	}
	rt.addBytes(int64(len(record)))

	var wg sync.WaitGroup
	wg.Add(2)
	pipe := func(dst, src net.Conn) {
		defer wg.Done()
		n, _ := io.Copy(dst, src)
		rt.addBytes(n)
		if tc, ok := dst.(*net.TCPConn); ok {
			_ = tc.CloseWrite()
		}
	}
	go pipe(upstream, client)
	go pipe(client, upstream)
	wg.Wait()
}

func detectPublicIPv4(client *http.Client) string {
	endpoints := []string{
		"https://api.ipify.org",
		"https://ifconfig.me/ip",
		"https://icanhazip.com",
	}
	for _, ep := range endpoints {
		req, err := http.NewRequest(http.MethodGet, ep, nil)
		if err != nil {
			continue
		}
		resp, err := client.Do(req)
		if err != nil {
			continue
		}
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 128))
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			continue
		}
		candidate := strings.TrimSpace(string(body))
		if ip := net.ParseIP(candidate); ip != nil && ip.To4() != nil && !ip.IsPrivate() && !ip.IsLoopback() && !ip.IsUnspecified() && !ip.IsLinkLocalUnicast() {
			return ip.To4().String()
		}
	}
	return ""
}

func (rt *relayRuntime) sendHeartbeat(ctx context.Context, client *http.Client) {
	if rt.cfg.ControlURL == "" || rt.cfg.NodeID == "" || rt.cfg.Token == "" {
		return
	}
	if strings.TrimSpace(rt.cfg.AdvertiseHost) == "" {
		if detected := detectPublicIPv4(client); detected != "" {
			rt.cfg.AdvertiseHost = detected
			log.Printf("[opsdeck-relay] 已自动探测对外公网 IPv4: %s", detected)
		}
	}
	now := time.Now()
	rt.rotatePeriodIfNeeded(now)
	rt.mu.Lock()
	pk := rt.periodKey
	rt.mu.Unlock()

	payload, _ := json.Marshal(map[string]any{
		"nodeId":      rt.cfg.NodeID,
		"host":        rt.cfg.AdvertiseHost,
		"port":        rt.cfg.Port,
		"usedBytes":   rt.usedBytes.Load(),
		"periodKey":   pk,
		"draining":    rt.draining.Load(),
		"activeConns": rt.activeConns.Load(),
		"version":     relayVersion,
	})
	endpoint := strings.TrimRight(rt.cfg.ControlURL, "/") + "/api/relay/heartbeat"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-AutoShip-Request", "1")
	req.Header.Set("Authorization", "Bearer "+rt.cfg.Token)
	resp, err := client.Do(req)
	if err != nil {
		log.Printf("[opsdeck-relay] 心跳上报失败: %v", err)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		log.Printf("[opsdeck-relay] 心跳响应异常: HTTP %d", resp.StatusCode)
		return
	}
	var ack struct {
		Enabled        bool  `json:"enabled"`
		Draining       bool  `json:"draining"`
		MonthlyQuotaGB int64 `json:"monthlyQuotaGb"`
		ResetDay       int   `json:"resetDay"`
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 8192)).Decode(&ack) == nil {
		rt.enabled.Store(ack.Enabled)
		rt.quotaGB.Store(ack.MonthlyQuotaGB)
		if ack.ResetDay >= 1 && ack.ResetDay <= 28 {
			rt.resetDay.Store(int64(ack.ResetDay))
		}
		rt.refreshDrainFlag()
		if ack.Draining {
			rt.draining.Store(true)
		}
	}
}

func main() {
	var cfg relayConfig
	flag.StringVar(&cfg.ControlURL, "control", os.Getenv("OPSDECK_RELAY_CONTROL"), "控制面地址（如 https://opsdeck.itzkb.cn）")
	flag.StringVar(&cfg.NodeID, "node-id", os.Getenv("OPSDECK_RELAY_NODE_ID"), "中继节点 ID")
	flag.StringVar(&cfg.Token, "token", os.Getenv("OPSDECK_RELAY_TOKEN"), "中继节点令牌")
	flag.StringVar(&cfg.AdvertiseHost, "host", os.Getenv("OPSDECK_RELAY_HOST"), "可选对外广播公网 IP（留空则由控制面自动识别）")
	flag.IntVar(&cfg.Port, "port", 18443, "中继监听端口（避开 80/443）")
	flag.StringVar(&cfg.TargetSNI, "target-sni", "opsdeck.itzkb.cn", "唯一允许透传的 TLS SNI 域名")
	flag.StringVar(&cfg.UpstreamAddr, "upstream", "opsdeck.itzkb.cn:443", "固定上游源站地址（host:port）")
	flag.Int64Var(&cfg.MonthlyQuotaGB, "quota-gb", 0, "月度流量上限（GB，0 表示不限，90% 自动排空）")
	flag.IntVar(&cfg.ResetDay, "reset-day", 1, "每月流量重置日（1-28）")
	flag.StringVar(&cfg.StateFile, "state-file", "/var/lib/opsdeck-relay/state.json", "流量统计持久化路径")
	flag.IntVar(&cfg.MaxConns, "max-conns", 512, "最大并发转发连接数")
	flag.DurationVar(&cfg.HeartbeatEvery, "heartbeat", 20*time.Second, "心跳上报间隔")
	flag.Parse()

	if cfg.Port < 1024 || cfg.Port > 65535 {
		log.Fatal("端口需在 1024-65535 之间")
	}
	if cfg.TargetSNI == "" || cfg.UpstreamAddr == "" {
		log.Fatal("必须指定 -target-sni 与 -upstream")
	}
	cfg.ListenAddr = fmt.Sprintf(":%d", cfg.Port)

	rt := newRelayRuntime(cfg, time.Now())
	ln, err := net.Listen("tcp", cfg.ListenAddr)
	if err != nil {
		log.Fatalf("监听中继端口 %s 失败: %v", cfg.ListenAddr, err)
	}
	log.Printf("[opsdeck-relay v%s] 已启动监听 %s -> 上游 %s（仅放行 SNI=%s，月限 %dGB）",
		relayVersion, cfg.ListenAddr, cfg.UpstreamAddr, cfg.TargetSNI, cfg.MonthlyQuotaGB)

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	httpClient := &http.Client{Timeout: 10 * time.Second}
	go func() {
		rt.sendHeartbeat(ctx, httpClient)
		hbTicker := time.NewTicker(cfg.HeartbeatEvery)
		saveTicker := time.NewTicker(10 * time.Second)
		defer hbTicker.Stop()
		defer saveTicker.Stop()
		for {
			select {
			case <-ctx.Done():
				rt.saveState(time.Now())
				return
			case <-hbTicker.C:
				rt.sendHeartbeat(ctx, httpClient)
			case <-saveTicker.C:
				rt.saveState(time.Now())
			}
		}
	}()

	go func() {
		<-ctx.Done()
		_ = ln.Close()
	}()

	for {
		conn, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil {
				break
			}
			continue
		}
		go rt.handleConn(conn)
	}
	rt.saveState(time.Now())
}
