// 作者：Lethe；创建日期：2026-12-19。
// 积分兑换、账本、后台配额与订阅权益保留测试。
package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func pointsTestUser(t *testing.T, a *App, name string) (User, []*http.Cookie) {
	t.Helper()
	u := User{ID: newID(), Username: name, Name: name, Role: "viewer"}
	a.store.mu.Lock()
	a.store.state.Users = append(a.store.state.Users, u)
	if a.store.state.Subscriptions == nil {
		a.store.state.Subscriptions = map[string]UserSubscription{}
	}
	a.store.state.Subscriptions[u.ID] = defaultSubscriptionFor(u, a.now())
	a.store.mu.Unlock()
	if err := a.collab.write(context.Background(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO account_lifecycle(user_id,state,permission_version,display_name,legacy_role,updated_at) VALUES(?, 'active', 1, ?, 'viewer', ?)`, u.ID, name, ms(a.now()))
		return err
	}); err != nil {
		t.Fatal(err)
	}
	token := newID() + newID()
	a.mu.Lock()
	a.sessions[sessionKey(token)] = session{User: u, Expires: a.sessionNow().Add(24 * time.Hour)}
	a.mu.Unlock()
	return u, []*http.Cookie{{Name: "autoship_session", Value: token}}
}

func pointsTestBalance(a *App, u User, balance int64) {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	sub := a.store.state.Subscriptions[u.ID]
	sub.PointsBalance = balance
	a.store.state.Subscriptions[u.ID] = sub
}
func pointsTestSub(a *App, u User) UserSubscription {
	a.store.mu.RLock()
	defer a.store.mu.RUnlock()
	return a.effectiveSubscriptionLocked(u, a.now())
}
func pointsAssertStatus(t *testing.T, r *httptest.ResponseRecorder, want int) {
	t.Helper()
	if r.Code != want {
		t.Fatalf("状态码错误：期望 %d，实际 %d，响应 %s", want, r.Code, r.Body.String())
	}
}

func TestPointsRedeemLedgerAndPermanentQuota(t *testing.T) {
	a, _, admin := newCommercialTestApp(t, true)
	u, cookies := pointsTestUser(t, a, "积分兑换用户")
	h := a.Handler()
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	a.now = func() time.Time { return now }
	pointsTestBalance(a, u, 1000)
	for _, tc := range []struct {
		id       string
		quantity int
	}{{"server_1", 2}, {"device_1", 1}, {"premium_relay_7d", 1}, {"premium_relay_30d", 1}} {
		pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/account/points/redeem", map[string]any{"itemId": tc.id, "quantity": tc.quantity}, cookies), 200)
	}
	sub := pointsTestSub(a, u)
	if sub.BonusServers != 2 || sub.BonusDevices != 1 || sub.PointsBalance != 470 || sub.MaxServers != sub.BaseMaxServers+2 || sub.MaxDevices != sub.BaseMaxDevices+1 || !sub.PremiumRelayExpiresAt.Equal(now.AddDate(0, 0, 37)) {
		t.Fatalf("兑换奖励错误：%+v", sub)
	}
	for _, q := range []int{0, 101, -1} {
		pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/account/points/redeem", map[string]any{"itemId": "server_1", "quantity": q}, cookies), 400)
	}
	pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/account/points/redeem", map[string]any{"itemId": "server_1", "quantity": 100}, cookies), 400)
	if pointsTestSub(a, u).PointsBalance != 470 {
		t.Fatal("失败的兑换改变了余额")
	}
	rr := doCommercialJSON(t, h, "GET", "/api/account/points", nil, cookies)
	pointsAssertStatus(t, rr, 200)
	var overview struct {
		Balance    int64
		TotalSpent int64
		Ledger     []PointsLedgerEntry
		Items      []PointsRedeemItem
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &overview); err != nil {
		t.Fatal(err)
	}
	if overview.Balance != 470 || overview.TotalSpent != 530 || len(overview.Ledger) != 4 || len(overview.Items) != 4 {
		t.Fatalf("账本统计错误：%+v", overview)
	}
	pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/admin/commercial/users/"+u.ID, map[string]any{"plan": "pro"}, admin), 200)
	sub = pointsTestSub(a, u)
	if sub.BonusServers != 2 || sub.BonusDevices != 1 || sub.PointsBalance != 470 || sub.MaxServers != 102 {
		t.Fatalf("切换套餐丢失永久权益：%+v", sub)
	}
	pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/admin/commercial/users/"+u.ID, map[string]any{"expiresAt": "2026-12-18"}, admin), 200)
	sub = pointsTestSub(a, u)
	if sub.Plan != "free" || sub.BonusServers != 2 || sub.MaxServers != 7 || sub.MaxDevices != 3 || sub.PointsBalance != 470 || sub.PremiumRelayExpiresAt == nil {
		t.Fatalf("过期回落丢失权益：%+v", sub)
	}
}

func TestPointsAdminAdjustmentsAndValidation(t *testing.T) {
	a, _, admin := newCommercialTestApp(t, true)
	u, cookies := pointsTestUser(t, a, "配额管理用户")
	h := a.Handler()
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	a.now = func() time.Time { return now }
	rr := doCommercialJSON(t, h, "POST", "/api/admin/commercial/users/"+u.ID, map[string]any{"bonusServers": 3, "bonusDevices": 2, "premiumRelayExpiresAt": "2026-12-20T12:00:00Z", "addPremiumRelayDays": 7, "pointsDelta": 80, "pointsNote": "管理员测试调整"}, admin)
	pointsAssertStatus(t, rr, 200)
	sub := pointsTestSub(a, u)
	if sub.BonusServers != 3 || sub.BonusDevices != 2 || sub.PointsBalance != 80 || !sub.PremiumRelayExpiresAt.Equal(now.AddDate(0, 0, 8)) {
		t.Fatalf("后台调整结果错误：%+v", sub)
	}
	var row commercialUserRow
	if err := json.Unmarshal(rr.Body.Bytes(), &row); err != nil {
		t.Fatal(err)
	}
	if row.MaxServers != 8 || row.BaseMaxServers != 5 || row.BonusServers != 3 || row.PointsBalance != 80 {
		t.Fatalf("后台返回配额错误：%+v", row)
	}
	pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/admin/commercial/users/"+u.ID, map[string]any{"addServers": -1, "addDevices": 1, "pointsDelta": -20}, admin), 200)
	for _, payload := range []map[string]any{{"bonusServers": -1}, {"addDevices": -100}, {"premiumRelayExpiresAt": "无效时间"}, {"pointsDelta": -100}, {"bonusServers": 8, "pointsDelta": -100}} {
		pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/admin/commercial/users/"+u.ID, payload, admin), 400)
	}
	sub = pointsTestSub(a, u)
	if sub.BonusServers != 2 || sub.BonusDevices != 3 || sub.PointsBalance != 60 {
		t.Fatalf("非法调整改变了原值：%+v", sub)
	}
	rr = doCommercialJSON(t, h, "GET", "/api/account/points", nil, cookies)
	var data struct{ Ledger []PointsLedgerEntry }
	if err := json.Unmarshal(rr.Body.Bytes(), &data); err != nil {
		t.Fatal(err)
	}
	if len(data.Ledger) != 2 || data.Ledger[0].Reason != "admin_adjust" {
		t.Fatalf("缺少后台积分流水：%+v", data)
	}
	pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/admin/commercial/users/"+u.ID, map[string]any{"premiumRelayExpiresAt": ""}, admin), 200)
	if pointsTestSub(a, u).PremiumRelayExpiresAt != nil {
		t.Fatal("空串未清空优质权益")
	}
	pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/admin/commercial/users/"+u.ID, map[string]any{"pointsDelta": 1}, cookies), 403)
}

func TestPointsConfigPersistenceAndAccess(t *testing.T) {
	a, dir, admin := newCommercialTestApp(t, true)
	_, cookies := pointsTestUser(t, a, "积分规则用户")
	h := a.Handler()
	cfg := defaultPointsConfig()
	cfg.IntervalSeconds = 60
	cfg.MaxRelaysPerUser = 2
	pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/admin/commercial/points-config", map[string]any{"config": cfg}, cookies), 403)
	pointsAssertStatus(t, doCommercialJSON(t, h, "GET", "/api/admin/commercial/points-config", nil, nil), 401)
	pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/admin/commercial/points-config", map[string]any{"config": cfg}, admin), 200)
	bad := cfg
	bad.IntervalSeconds = 0
	pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/admin/commercial/points-config", map[string]any{"config": bad}, admin), 400)
	badItems := defaultPointsItems()
	badItems[0].Cost = -1
	pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/admin/commercial/points-config", map[string]any{"items": badItems}, admin), 400)
	copyApp := &App{store: &Store{dir: dir}}
	s := copyApp.pointsState()
	if s.loadErr != nil || s.Config.IntervalSeconds != 60 || s.Config.MaxRelaysPerUser != 2 || len(s.Items) != 4 {
		t.Fatalf("规则未持久化：%+v", s)
	}
}

func TestPointsRedeemRollbackAndConcurrentBalance(t *testing.T) {
	a, dir, _ := newCommercialTestApp(t, true)
	u, cookies := pointsTestUser(t, a, "积分并发用户")
	pointsTestBalance(a, u, 100)
	h := a.Handler()
	// 用同名目录稳定模拟账本文件写入失败，避免依赖操作系统权限差异。
	path := filepath.Join(dir, "points-store.json")
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	// 提前加载默认配置，随后让文件替换失败。
	a.points = &pointsState{pointsStoreFile: pointsStoreFile{Config: defaultPointsConfig(), Items: defaultPointsItems()}}
	pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/account/points/redeem", map[string]any{"itemId": "server_1", "quantity": 1}, cookies), 500)
	sub := pointsTestSub(a, u)
	if sub.PointsBalance != 100 || sub.BonusServers != 0 || len(a.points.Ledger) != 0 {
		t.Fatal("保存失败未回滚余额或奖励")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	codes := make(chan int, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			codes <- doCommercialJSON(t, h, "POST", "/api/account/points/redeem", map[string]any{"itemId": "server_1", "quantity": 1}, cookies).Code
		}()
	}
	wg.Wait()
	close(codes)
	successes := 0
	for code := range codes {
		if code == 200 {
			successes++
		} else if code != 400 {
			t.Fatalf("并发兑换状态错误：%d", code)
		}
	}
	sub = pointsTestSub(a, u)
	if successes != 1 || sub.PointsBalance != 0 || sub.BonusServers != 1 {
		t.Fatalf("并发扣款错误：成功 %d 次，订阅 %+v", successes, sub)
	}
}

func TestPointsQuotaUnlimitedAndIdempotent(t *testing.T) {
	for _, base := range []int{0, 5} {
		sub := UserSubscription{MaxServers: base, MaxDevices: base, BonusServers: 3, BonusDevices: 2}
		applyBonusQuota(&sub)
		applyBonusQuota(&sub)
		wantS, wantD := 0, 0
		if base > 0 {
			wantS = 8
			wantD = 7
		}
		if sub.MaxServers != wantS || sub.MaxDevices != wantD {
			t.Fatalf("配额叠加错误：%+v", sub)
		}
		stored := baseSubscription(sub)
		if stored.MaxServers != base || stored.MaxDevices != base {
			t.Fatalf("存储配额重复叠加：%+v", stored)
		}
	}
}

func TestPointsRenewalPaymentAndLicensePreserveBenefits(t *testing.T) {
	a, _, admin := newCommercialTestApp(t, true)
	u, cookies := pointsTestUser(t, a, "续费权益用户")
	h := a.Handler()
	pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/admin/commercial/users/"+u.ID, map[string]any{"bonusServers": 3, "bonusDevices": 2, "addPremiumRelayDays": 7, "pointsDelta": 200}, admin), 200)
	code := newID()
	a.store.mu.Lock()
	a.store.state.RedeemCodes = append(a.store.state.RedeemCodes, RedeemCode{Code: code, Plan: "pro", DurationDays: 30, CreatedAt: a.now()})
	a.store.mu.Unlock()
	pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/account/redeem", map[string]any{"code": code}, cookies), 200)
	sub := pointsTestSub(a, u)
	if sub.Plan != "pro" || sub.MaxServers != 103 || sub.MaxDevices != 7 || sub.PointsBalance != 200 || sub.PremiumRelayExpiresAt == nil {
		t.Fatalf("兑换码丢失永久权益：%+v", sub)
	}
	a.store.mu.Lock()
	a.store.state.PaymentOrders = append(a.store.state.PaymentOrders, PaymentOrder{UserID: u.ID, Plan: "team", AmountCents: 12900, DurationDays: 30, Status: "pending"})
	err := a.applyPaidOrderLocked(len(a.store.state.PaymentOrders)-1, "测试支付流水", a.now())
	a.store.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	sub = pointsTestSub(a, u)
	if sub.Plan != "team" || sub.MaxServers != 503 || sub.MaxDevices != 22 || sub.BonusServers != 3 || sub.BonusDevices != 2 || sub.PointsBalance != 200 || sub.PremiumRelayExpiresAt == nil {
		t.Fatalf("支付升级丢失永久权益：%+v", sub)
	}
	rr := doCommercialJSON(t, h, "GET", "/api/account/subscription", nil, cookies)
	pointsAssertStatus(t, rr, 200)
	var exported struct {
		LicenseToken string
		PublicKey    string
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &exported); err != nil {
		t.Fatal(err)
	}
	pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/license/activate", map[string]any{"token": exported.LicenseToken, "publicKey": exported.PublicKey, "source": "cloud"}, admin), 200)
	a.store.mu.RLock()
	merged := a.effectiveEntitlementsLocked(u, a.now())
	a.store.mu.RUnlock()
	if merged.MaxServers != 503 || merged.MaxDevices != 22 || merged.BonusServers != 3 || merged.PointsBalance != 200 || merged.PremiumRelayExpiresAt == nil {
		t.Fatalf("客户端授权合并重复叠加或丢失权益：%+v", merged)
	}
}

func TestPointsInterruptedTransactionRecovery(t *testing.T) {
	a, dir, _ := newCommercialTestApp(t, true)
	u, cookies := pointsTestUser(t, a, "事务恢复用户")
	pointsTestBalance(a, u, 100)
	node, _ := relayTestCreate(t, a, cookies, false, true)
	rs := a.relayState()
	rs.mu.Lock()
	beforeNode := *rs.nodes[node.ID]
	rs.nodes[node.ID].TotalPointsEarned = 10
	rs.nodes[node.ID].OnlineSeconds = 3600
	if err := a.persistRelaysLocked(rs); err != nil {
		t.Fatal(err)
	}
	rs.mu.Unlock()
	a.store.mu.Lock()
	beforeSub := a.store.state.Subscriptions[u.ID]
	changed := beforeSub
	changed.PointsBalance = 110
	a.store.state.Subscriptions[u.ID] = changed
	if err := a.store.saveLocked(); err != nil {
		t.Fatal(err)
	}
	a.store.mu.Unlock()
	// 模拟余额、节点已写入，但积分事务尚未完成最后提交。
	ps := a.pointsState()
	ps.mu.Lock()
	ps.Pending = &pointsTransaction{UserID: u.ID, BeforeSubscription: &beforeSub, BeforeRelay: &beforeNode, LedgerSize: 0}
	ps.Ledger = append(ps.Ledger, PointsLedgerEntry{ID: newID(), UserID: u.ID, Delta: 10, Balance: 110, Reason: "relay_uptime", At: a.now()})
	if err := a.persistPointsLocked(ps); err != nil {
		t.Fatal(err)
	}
	ps.mu.Unlock()
	restarted, err := New(dir, dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = restarted.collab.close() })
	sub := pointsTestSub(restarted, u)
	if sub.PointsBalance != 100 {
		t.Fatalf("中断事务余额未恢复：%+v", sub)
	}
	restored := restarted.relayState().nodes[node.ID]
	if restored.TotalPointsEarned != 0 || restored.OnlineSeconds != 0 {
		t.Fatalf("中断事务节点未恢复：%+v", restored)
	}
	if restarted.pointsState().Pending != nil || len(restarted.pointsState().Ledger) != 0 {
		t.Fatal("中断事务账本未恢复")
	}
}

func TestPointsSubscriptionSaveFailureRollback(t *testing.T) {
	a, dir, _ := newCommercialTestApp(t, true)
	u, cookies := pointsTestUser(t, a, "订阅保存失败用户")
	pointsTestBalance(a, u, 100)
	a.store.mu.Lock()
	if err := a.store.saveLocked(); err != nil {
		t.Fatal(err)
	}
	a.store.mu.Unlock()
	statePath := filepath.Join(dir, "state.json")
	backup := filepath.Join(dir, "state-test-backup.json")
	if err := os.Rename(statePath, backup); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(statePath, 0700); err != nil {
		t.Fatal(err)
	}
	pointsAssertStatus(t, doCommercialJSON(t, a.Handler(), "POST", "/api/account/points/redeem", map[string]any{"itemId": "server_1", "quantity": 1}, cookies), 500)
	sub := pointsTestSub(a, u)
	if sub.PointsBalance != 100 || sub.BonusServers != 0 {
		t.Fatalf("订阅写入失败未撤回奖励：%+v", sub)
	}
	if err := os.Remove(statePath); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(backup, statePath); err != nil {
		t.Fatal(err)
	}
	restarted, err := New(dir, dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = restarted.collab.close() })
	sub = pointsTestSub(restarted, u)
	if sub.PointsBalance != 100 || sub.BonusServers != 0 || len(restarted.pointsState().Ledger) != 0 {
		t.Fatal("重启未恢复保存失败的兑换事务")
	}
}
