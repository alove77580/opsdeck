package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type arcadeTestEnv struct {
	t      *testing.T
	a      *App
	clock  time.Time
	admin  User
	alice  User
	adminC *http.Cookie
	aliceC *http.Cookie
}

func newArcadeTestEnv(t *testing.T) *arcadeTestEnv {
	t.Helper()
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "test-admin-password-123456")
	dir := t.TempDir()
	a, err := New(dir, "")
	if err != nil {
		t.Fatalf("New() failed: %v", err)
	}
	t.Cleanup(func() { _ = a.collab.close() })

	clock := time.Date(2026, 12, 1, 4, 0, 0, 0, time.UTC) // 2026-12-01 12:00 CST
	env := &arcadeTestEnv{t: t, a: a, clock: clock}
	a.now = func() time.Time { return env.clock }

	env.admin = User{ID: "u-admin", Username: "admin", Name: "管理员"}
	env.alice = User{ID: "u-alice", Username: "alice", Name: "爱丽丝"}

	a.store.mu.Lock()
	// Avoid duplicating any auto-seeded username == "admin".
	filtered := make([]User, 0, len(a.store.state.Users))
	for _, u := range a.store.state.Users {
		if u.Username != "admin" && u.Username != "alice" && u.ID != env.admin.ID && u.ID != env.alice.ID {
			filtered = append(filtered, u)
		}
	}
	a.store.state.Users = append(filtered, env.admin, env.alice)
	a.store.mu.Unlock()

	err = a.collab.write(context.Background(), func(tx *sql.Tx) error {
		for _, u := range []User{env.admin, env.alice} {
			if _, err := tx.Exec(`
				INSERT INTO account_lifecycle(user_id, state, display_name, updated_at)
				VALUES(?, 'active', ?, 0)
				ON CONFLICT(user_id) DO UPDATE SET state = 'active', display_name = excluded.display_name`,
				u.ID, u.Name); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("seed lifecycle failed: %v", err)
	}

	addSession := func(u User) *http.Cookie {
		tok := "tok-" + u.ID
		a.mu.Lock()
		a.sessions[sessionKey(tok)] = session{User: User{ID: u.ID}, Expires: time.Now().Add(time.Hour)}
		a.mu.Unlock()
		return &http.Cookie{Name: "autoship_session", Value: tok}
	}
	env.adminC = addSession(env.admin)
	env.aliceC = addSession(env.alice)
	return env
}

func (e *arcadeTestEnv) req(method, path string, body any, cookie *http.Cookie) *httptest.ResponseRecorder {
	e.t.Helper()
	var buf []byte
	if body != nil {
		var err error
		buf, err = json.Marshal(body)
		if err != nil {
			e.t.Fatalf("marshal body failed: %v", err)
		}
	}
	r := httptest.NewRequest(method, path, bytes.NewReader(buf))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("X-AutoShip-Request", "1")
	if cookie != nil {
		r.AddCookie(cookie)
	}
	w := httptest.NewRecorder()
	e.a.Handler().ServeHTTP(w, r)
	return w
}

func decodeMap(t *testing.T, w *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode JSON failed (%d): %s (%v)", w.Code, w.Body.String(), err)
	}
	return out
}

func assertCode(t *testing.T, w *httptest.ResponseRecorder, want int, label string) {
	t.Helper()
	if w.Code != want {
		t.Fatalf("%s: got HTTP %d, want %d; body=%s", label, w.Code, want, w.Body.String())
	}
}

func TestPluginSavesIsolationGzipAndConflict(t *testing.T) {
	env := newArcadeTestEnv(t)

	// 1. Unauthenticated requests return 401.
	assertCode(t, env.req("GET", "/api/plugin-saves/ide-arcade", nil, nil), 401, "list unauth")
	assertCode(t, env.req("GET", "/api/plugin-saves/ide-arcade/pack_save_pvz1", nil, nil), 401, "get unauth")
	assertCode(t, env.req("PUT", "/api/plugin-saves/ide-arcade/pack_save_pvz1", map[string]any{"data": map[string]any{"k": "v"}}, nil), 401, "put unauth")
	assertCode(t, env.req("DELETE", "/api/plugin-saves/ide-arcade/pack_save_pvz1", nil, nil), 401, "delete unauth")

	// 2. Admin saves pack_save_pvz1 with > 10KB JSON payload to trigger gzip.
	bigBlob := strings.Repeat("pvz-wave-data-0123456789-", 500) // ~12.5 KB
	payload := map[string]any{"level": 12, "sun": 950, "blob": bigBlob}
	rawCompact, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	if len(rawCompact) <= 10*1024 {
		t.Fatalf("expected payload > 10KB, got %d", len(rawCompact))
	}
	wantSumBytes := sha256.Sum256(rawCompact)
	wantSum := hex.EncodeToString(wantSumBytes[:])

	putRes := env.req("PUT", "/api/plugin-saves/ide-arcade/pack_save_pvz1", map[string]any{
		"data":              payload,
		"expectedRevision":  0,
		"migratedFromLocal": true,
	}, env.adminC)
	assertCode(t, putRes, 200, "admin put pvz1")
	if etag := putRes.Header().Get("ETag"); etag != `"rev-1"` {
		t.Fatalf("expected ETag \"rev-1\", got %q", etag)
	}
	putBody := decodeMap(t, putRes)
	if putBody["sha256"] != wantSum || int64(putBody["revision"].(float64)) != 1 || putBody["migratedFromLocal"] != true {
		t.Fatalf("unexpected put metadata: %+v", putBody)
	}

	// Verify stored row uses gzip encoding in SQLite.
	var storedEncoding string
	if err := env.a.collab.db.QueryRow(`SELECT encoding FROM plugin_saves WHERE user_id = ? AND plugin_id = ? AND slot = ?`,
		env.admin.ID, "ide-arcade", "pack_save_pvz1").Scan(&storedEncoding); err != nil {
		t.Fatalf("query stored encoding: %v", err)
	}
	if storedEncoding != "gzip" {
		t.Fatalf("expected gzip encoding in DB, got %q", storedEncoding)
	}

	// Gzip round-trip GET.
	getRes := env.req("GET", "/api/plugin-saves/ide-arcade/pack_save_pvz1", nil, env.adminC)
	assertCode(t, getRes, 200, "admin get pvz1")
	if etag := getRes.Header().Get("ETag"); etag != `"rev-1"` {
		t.Fatalf("expected GET ETag \"rev-1\", got %q", etag)
	}
	getBody := decodeMap(t, getRes)
	gotData := getBody["data"].(map[string]any)
	if gotData["blob"] != bigBlob || int(gotData["level"].(float64)) != 12 {
		t.Fatalf("gzip round-trip mismatch")
	}

	// 3. Stale expectedRevision returns 409 Conflict.
	conflictRes := env.req("PUT", "/api/plugin-saves/ide-arcade/pack_save_pvz1", map[string]any{
		"data":             map[string]any{"level": 99},
		"expectedRevision": 0,
	}, env.adminC)
	assertCode(t, conflictRes, 409, "stale revision conflict")
	conflictBody := decodeMap(t, conflictRes)
	if int64(conflictBody["currentRevision"].(float64)) != 1 || conflictBody["currentSha256"] != wantSum {
		t.Fatalf("unexpected conflict body: %+v", conflictBody)
	}

	// 4. Isolation: alice gets 404 and cannot overwrite admin's save even passing userId in body/query.
	assertCode(t, env.req("GET", "/api/plugin-saves/ide-arcade/pack_save_pvz1?userId="+env.admin.ID, nil, env.aliceC), 404, "alice get admin save")
	alicePut := env.req("PUT", "/api/plugin-saves/ide-arcade/pack_save_pvz1?userId="+env.admin.ID, map[string]any{
		"userId": env.admin.ID,
		"data":   map[string]any{"level": 1, "owner": "alice"},
	}, env.aliceC)
	assertCode(t, alicePut, 200, "alice put own scoped save")

	// Confirm admin's save is completely untouched!
	adminVerify := decodeMap(t, env.req("GET", "/api/plugin-saves/ide-arcade/pack_save_pvz1", nil, env.adminC))
	if int64(adminVerify["revision"].(float64)) != 1 || adminVerify["sha256"] != wantSum {
		t.Fatalf("admin save was modified by alice! body=%+v", adminVerify)
	}

	// Delete only deletes caller's save.
	assertCode(t, env.req("DELETE", "/api/plugin-saves/ide-arcade/pack_save_pvz1?userId="+env.admin.ID, nil, env.aliceC), 200, "alice delete")
	assertCode(t, env.req("GET", "/api/plugin-saves/ide-arcade/pack_save_pvz1", nil, env.aliceC), 404, "alice deleted")
	assertCode(t, env.req("GET", "/api/plugin-saves/ide-arcade/pack_save_pvz1", nil, env.adminC), 200, "admin intact")
}

func TestArcadeCloudAuthMigrateEconomyAndLoans(t *testing.T) {
	env := newArcadeTestEnv(t)

	// 1. Unauthenticated requests return 401.
	assertCode(t, env.req("GET", "/api/arcade/bootstrap", nil, nil), 401, "bootstrap unauth")
	assertCode(t, env.req("POST", "/api/arcade/init", map[string]any{}, nil), 401, "init unauth")
	assertCode(t, env.req("POST", "/api/arcade/migrate", map[string]any{}, nil), 401, "migrate unauth")
	assertCode(t, env.req("POST", "/api/arcade/checkin", map[string]any{}, nil), 401, "checkin unauth")
	assertCode(t, env.req("GET", "/api/arcade/leaderboard", nil, nil), 401, "leaderboard unauth")
	assertCode(t, env.req("POST", "/api/arcade/loans", map[string]any{}, nil), 401, "loans unauth")

	// Bootstrap before init: exists=false, wallet=null.
	boot0 := decodeMap(t, env.req("GET", "/api/arcade/bootstrap", nil, env.adminC))
	if boot0["exists"] != false || boot0["wallet"] != nil {
		t.Fatalf("expected uninitialized bootstrap, got %+v", boot0)
	}

	// 2. First-time auto-migration clamps balance & sets migratedFromLocal=true.
	migRes := env.req("POST", "/api/arcade/migrate", map[string]any{
		"economy": map[string]any{
			"balance":           999999,
			"totalWins":         3,
			"unlockedPermanent": map[string]any{"doudizhu_tracker": false, "evil_feat": true},
			"achievements":      []string{"win_5", "not_real"},
		},
		"stats": map[string]any{
			"byGame": map[string]any{
				"gomoku": map[string]any{"wins": 3, "losses": 1, "draws": 0, "bestScore": 1500, "lastPlayedAt": env.clock.UnixMilli()},
			},
			"recent": []map[string]any{
				{"id": "r1", "game": "gomoku", "outcome": "win", "score": 1500, "playedAt": env.clock.UnixMilli()},
			},
		},
	}, env.adminC)
	assertCode(t, migRes, 200, "admin migrate")
	migBody := decodeMap(t, migRes)
	migWallet := migBody["wallet"].(map[string]any)
	if int64(migWallet["balance"].(float64)) != 50000 || migWallet["migratedFromLocal"] != true {
		t.Fatalf("expected clamped balance 50000 and migratedFromLocal=true, got %+v", migWallet)
	}
	if achs := migWallet["achievements"].([]any); len(achs) != 1 || achs[0] != "win_5" {
		t.Fatalf("expected filtered achievements [win_5], got %+v", achs)
	}

	// Second migrate returns 409 and never overwrites cloud data.
	mig2 := env.req("POST", "/api/arcade/migrate", map[string]any{
		"economy": map[string]any{"balance": 123},
	}, env.adminC)
	assertCode(t, mig2, 409, "second migrate conflict")
	mig2Wallet := decodeMap(t, mig2)["wallet"].(map[string]any)
	if int64(mig2Wallet["balance"].(float64)) != 50000 {
		t.Fatalf("second migrate overwrote balance: %+v", mig2Wallet)
	}

	// 3. Init alice with 500 beans.
	aliceInit := decodeMap(t, env.req("POST", "/api/arcade/init", map[string]any{}, env.aliceC))
	aliceWallet := aliceInit["wallet"].(map[string]any)
	if int64(aliceWallet["balance"].(float64)) != 500 || aliceInit["created"] != true {
		t.Fatalf("unexpected alice init: %+v", aliceInit)
	}
	// Init is idempotent.
	aliceInit2 := decodeMap(t, env.req("POST", "/api/arcade/init", map[string]any{}, env.aliceC))
	if aliceInit2["created"] != false {
		t.Fatalf("expected idempotent init created=false")
	}

	// 4. Check-in idempotency + same-day duplicate conflict.
	ci1 := env.req("POST", "/api/arcade/checkin", map[string]any{"idempotencyKey": "ci-day1"}, env.aliceC)
	assertCode(t, ci1, 200, "alice checkin 1")
	ci1Body := decodeMap(t, ci1)
	if int64(ci1Body["beans"].(float64)) != 60 || int64(ci1Body["day"].(float64)) != 1 {
		t.Fatalf("unexpected checkin day 1: %+v", ci1Body)
	}
	// Replay same idempotencyKey -> 200, no extra beans.
	ciReplay := env.req("POST", "/api/arcade/checkin", map[string]any{"idempotencyKey": "ci-day1"}, env.aliceC)
	assertCode(t, ciReplay, 200, "alice checkin idem replay")
	replayBal := int64(decodeMap(t, ciReplay)["wallet"].(map[string]any)["balance"].(float64))
	if replayBal != 560 {
		t.Fatalf("checkin idempotency double-credited: balance=%d", replayBal)
	}
	// Different key same day -> 409.
	assertCode(t, env.req("POST", "/api/arcade/checkin", map[string]any{"idempotencyKey": "ci-day1-dup"}, env.aliceC), 409, "checkin same day dup")

	// 5. Match start + settle: solo daily cap (200), duplicate settle, online landlord 2x, achievement & permanent unlock.
	// Alice wins 5 master solo matches (50 each -> 50+50+50+50+0 = 200 capped).
	var totalSoloDelta int64
	var lastMatchID string
	for i := 0; i < 5; i++ {
		st := decodeMap(t, env.req("POST", "/api/arcade/matches/start", map[string]any{
			"gameKey": "gomoku", "mode": "solo", "difficulty": "master",
		}, env.aliceC))
		mid := st["matchId"].(string)
		lastMatchID = mid
		settleRes := env.req("POST", "/api/arcade/matches/"+mid+"/settle", map[string]any{
			"outcome": "win", "score": 1000 + i*100,
		}, env.aliceC)
		assertCode(t, settleRes, 200, fmt.Sprintf("solo settle %d", i))
		sb := decodeMap(t, settleRes)
		d := int64(sb["delta"].(float64))
		totalSoloDelta += d
		if i == 2 {
			// streak_3 (+150) should trigger on 3rd win!
			achs := sb["unlockedAchievements"].([]any)
			found := false
			for _, a := range achs {
				if a.(map[string]any)["id"] == "streak_3" {
					found = true
				}
			}
			if !found {
				t.Fatalf("expected streak_3 achievement on 3rd win, got %+v", achs)
			}
		}
	}
	if totalSoloDelta != 200 {
		t.Fatalf("expected solo daily cap 200, got %d", totalSoloDelta)
	}
	// Duplicate settle returns alreadySettled:true.
	dupSettle := decodeMap(t, env.req("POST", "/api/arcade/matches/"+lastMatchID+"/settle", map[string]any{
		"outcome": "win", "score": 9999,
	}, env.aliceC))
	if dupSettle["alreadySettled"] != true {
		t.Fatalf("expected alreadySettled=true, got %+v", dupSettle)
	}

	// Online doudizhu landlord win gives 2x stake (+100) and first_online (+120).
	ddzStart := decodeMap(t, env.req("POST", "/api/arcade/matches/start", map[string]any{
		"gameKey": "doudizhu", "mode": "online",
	}, env.aliceC))
	ddzSettle := decodeMap(t, env.req("POST", "/api/arcade/matches/"+ddzStart["matchId"].(string)+"/settle", map[string]any{
		"outcome": "win", "score": 2500, "isLandlord": true,
	}, env.aliceC))
	if int64(ddzSettle["delta"].(float64)) != 100 {
		t.Fatalf("expected landlord 2x win delta=100, got %+v", ddzSettle["delta"])
	}

	// Permanent unlock check for admin (balance already 50000 >= 1500): win 20 doudizhu games.
	var permUnlocked bool
	for i := 0; i < 20; i++ {
		st := decodeMap(t, env.req("POST", "/api/arcade/matches/start", map[string]any{
			"gameKey": "doudizhu", "mode": "solo", "difficulty": "casual",
		}, env.adminC))
		sb := decodeMap(t, env.req("POST", "/api/arcade/matches/"+st["matchId"].(string)+"/settle", map[string]any{
			"outcome": "win", "score": 800,
		}, env.adminC))
		for _, f := range sb["newlyUnlockedFeatures"].([]any) {
			if f == "doudizhu_tracker" {
				permUnlocked = true
			}
		}
	}
	if !permUnlocked {
		t.Fatalf("expected doudizhu_tracker permanent unlock after 20 doudizhu wins and balance >= 1500")
	}

	// 6. Helper redeem + board undo.
	redeemRes := env.req("POST", "/api/arcade/helpers/redeem", map[string]any{
		"feature": "doudizhu_tracker", "plan": "round", "idempotencyKey": "redeem-1",
	}, env.aliceC)
	assertCode(t, redeemRes, 200, "alice redeem helper")
	if int64(decodeMap(t, redeemRes)["cost"].(float64)) != 30 {
		t.Fatalf("expected round cost 30")
	}
	undoRes := env.req("POST", "/api/arcade/undo", map[string]any{
		"gameKey": "gomoku", "idempotencyKey": "undo-1",
	}, env.aliceC)
	assertCode(t, undoRes, 200, "alice undo")
	if int64(decodeMap(t, undoRes)["cost"].(float64)) != 25 {
		t.Fatalf("expected undo cost 25")
	}

	// 7. Full loan lifecycle: put alice in negative balance, request -> authz checks -> approve -> repay on time -> first_repay.
	// Set alice balance to -200 directly to test borrowing cleanly.
	if err := env.a.collab.write(context.Background(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`UPDATE arcade_wallets SET balance = -200 WHERE user_id = ?`, env.alice.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	loanReq := env.req("POST", "/api/arcade/loans", map[string]any{
		"lenderUserId": env.admin.ID, "amount": 500, "note": "周转一下",
	}, env.aliceC)
	assertCode(t, loanReq, 200, "alice create loan")
	loanID := decodeMap(t, loanReq)["loan"].(map[string]any)["id"].(string)

	// Non-lender (borrower alice) cannot approve -> 403.
	assertCode(t, env.req("POST", "/api/arcade/loans/"+loanID+"/decision", map[string]any{
		"decision": "approve",
	}, env.aliceC), 403, "borrower cannot approve")

	// Lender admin approves with 5% interest, 7 days.
	approveRes := env.req("POST", "/api/arcade/loans/"+loanID+"/decision", map[string]any{
		"decision": "approve", "repayMode": "days", "repayDays": 7, "interestRate": 5,
	}, env.adminC)
	assertCode(t, approveRes, 200, "admin approve loan")
	approvedLoan := decodeMap(t, approveRes)["loan"].(map[string]any)
	if approvedLoan["status"] != "active" || int64(approvedLoan["totalDue"].(float64)) != 525 {
		t.Fatalf("unexpected approved loan: %+v", approvedLoan)
	}

	// Overdue loan lock blocks redeem & undo.
	env.clock = env.clock.Add(8 * 24 * time.Hour)
	assertCode(t, env.req("POST", "/api/arcade/helpers/redeem", map[string]any{
		"feature": "mahjong_helper", "plan": "round",
	}, env.aliceC), 403, "overdue blocks redeem")
	assertCode(t, env.req("POST", "/api/arcade/undo", map[string]any{
		"gameKey": "gomoku",
	}, env.aliceC), 403, "overdue blocks undo")

	// Lender extends 7 days from now -> no longer overdue.
	assertCode(t, env.req("POST", "/api/arcade/loans/"+loanID+"/extend", map[string]any{
		"extraDays": 7,
	}, env.adminC), 200, "admin extend loan")

	// Non-borrower (lender admin) cannot repay -> 403.
	assertCode(t, env.req("POST", "/api/arcade/loans/"+loanID+"/repay", map[string]any{
		"amount": 525,
	}, env.adminC), 403, "lender cannot repay")

	// Borrower alice repays in full on time -> first_repay achievement (+180).
	repayRes := env.req("POST", "/api/arcade/loans/"+loanID+"/repay", map[string]any{
		"amount": 600,
	}, env.aliceC)
	assertCode(t, repayRes, 200, "alice repay loan")
	repayBody := decodeMap(t, repayRes)
	if int64(repayBody["applied"].(float64)) != 525 || repayBody["onTime"] != true || repayBody["remaining"].(float64) != 0 {
		t.Fatalf("unexpected repay result: %+v", repayBody)
	}
	repayAchs := repayBody["unlockedAchievements"].([]any)
	foundFirstRepay := false
	for _, a := range repayAchs {
		if a.(map[string]any)["id"] == "first_repay" {
			foundFirstRepay = true
		}
	}
	if !foundFirstRepay {
		t.Fatalf("expected first_repay achievement, got %+v", repayAchs)
	}

	// 8. Leaderboard returns both admin and alice with real stats and isSelf flags.
	lbAll := decodeMap(t, env.req("GET", "/api/arcade/leaderboard?game=all&metric=balance&limit=50", nil, env.aliceC))
	entries := lbAll["entries"].([]any)
	if len(entries) != 2 {
		t.Fatalf("expected 2 real leaderboard entries, got %d: %+v", len(entries), entries)
	}
	first := entries[0].(map[string]any)
	second := entries[1].(map[string]any)
	if first["username"] != "admin" || first["isSelf"] != false || int(first["rank"].(float64)) != 1 {
		t.Fatalf("unexpected rank 1: %+v", first)
	}
	if second["username"] != "alice" || second["isSelf"] != true || int(second["rank"].(float64)) != 2 {
		t.Fatalf("unexpected rank 2: %+v", second)
	}

	// Filter by game=gomoku & metric=wins -> alice (5 wins) ranks above admin (3 migrated wins).
	lbGomoku := decodeMap(t, env.req("GET", "/api/arcade/leaderboard?game=gomoku&metric=wins&limit=10", nil, env.aliceC))
	gEntries := lbGomoku["entries"].([]any)
	if len(gEntries) != 2 || gEntries[0].(map[string]any)["username"] != "alice" || int64(gEntries[0].(map[string]any)["wins"].(float64)) != 5 {
		t.Fatalf("unexpected gomoku wins leaderboard: %+v", gEntries)
	}

	// Extra checks: coop-stage reward & day-7 check-in tracker grant + round-mode loan forgive.
	env.clock = env.clock.Add(24 * time.Hour)
	coopRes := decodeMap(t, env.req("POST", "/api/arcade/coop-stage", map[string]any{"stage": 6}, env.aliceC))
	if int64(coopRes["delta"].(float64)) != 6 { // min(10, 4 + 6/3) = 6
		t.Fatalf("expected coop stage 6 delta=6, got %+v", coopRes)
	}

	// Round-mode loan request/approve/forgive lifecycle.
	if err := env.a.collab.write(context.Background(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`UPDATE arcade_wallets SET balance = -100 WHERE user_id = ?`, env.alice.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	l2Req := decodeMap(t, env.req("POST", "/api/arcade/loans", map[string]any{
		"lenderUserId": env.admin.ID, "amount": 100, "note": "按局借",
	}, env.aliceC))
	l2ID := l2Req["loan"].(map[string]any)["id"].(string)
	assertCode(t, env.req("POST", "/api/arcade/loans/"+l2ID+"/decision", map[string]any{
		"decision": "approve", "repayMode": "rounds", "repayRounds": 1, "interestRate": 10,
	}, env.adminC), 200, "approve rounds loan")
	// Settle 2 matches to push rounds_elapsed (2) > repay_rounds (1) -> overdue.
	for i := 0; i < 2; i++ {
		st := decodeMap(t, env.req("POST", "/api/arcade/matches/start", map[string]any{
			"gameKey": "tankbattle", "mode": "coop",
		}, env.aliceC))
		env.req("POST", "/api/arcade/matches/"+st["matchId"].(string)+"/settle", map[string]any{
			"outcome": "win", "score": 500, "coop": true,
		}, env.aliceC)
	}
	loansAfter := decodeMap(t, env.req("GET", "/api/arcade/loans", nil, env.aliceC))
	if loansAfter["hasOverdueLoan"] != true {
		t.Fatalf("expected hasOverdueLoan=true after exceeding repay_rounds, got %+v", loansAfter)
	}
	assertCode(t, env.req("POST", "/api/arcade/loans/"+l2ID+"/forgive", map[string]any{}, env.aliceC), 403, "borrower cannot forgive")
	assertCode(t, env.req("POST", "/api/arcade/loans/"+l2ID+"/forgive", map[string]any{}, env.adminC), 200, "lender forgive")
	loansForgiven := decodeMap(t, env.req("GET", "/api/arcade/loans", nil, env.aliceC))
	if loansForgiven["hasOverdueLoan"] != false {
		t.Fatalf("expected hasOverdueLoan=false after forgive, got %+v", loansForgiven)
	}
}
