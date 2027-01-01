package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	arcadeInitialBeans              int64 = 500
	arcadeDebtLimit                 int64 = -2000
	arcadeSoloDailyCap              int64 = 200
	arcadeOnlineBaseStake           int64 = 50
	arcadeDoudizhuLandlordMult      int64 = 2
	arcadeBoardUndoCost             int64 = 25
	arcadeDayMS                     int64 = 24 * 60 * 60 * 1000
	arcadeMaxMigratedBalance        int64 = 50000
	arcadeMaxLoanAmount             int64 = 2000
	arcadeMaxScore                  int64 = 100000000
	arcadeHistoryLimit                    = 100
	arcadeRecentMatchesLimit              = 50
	arcadeMaxIdempotencyKeyLen            = 128
	arcadeMaxBodyBytes              int64 = 1 << 20
	arcadeMaxMigratedCount          int64 = 100000
)

var (
	arcadeCST            = time.FixedZone("CST", 8*3600)
	arcadeGameKeyRe      = regexp.MustCompile(`^[a-z0-9_-]{1,32}$`)
	arcadeDateRe         = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	arcadeCheckInRewards = [7]int64{60, 80, 100, 120, 150, 180, 260}
	arcadeSoloWinRewards = map[string]int64{
		"casual":    20,
		"standard":  30,
		"challenge": 40,
		"master":    50,
	}
	arcadeGameTitles = map[string]string{
		"gomoku":      "五子棋 (15×15)",
		"xiangqi":     "中国象棋",
		"junqi":       "军棋翻棋",
		"weiqi":       "围棋 (9×9)",
		"game2048":    "2048",
		"doudizhu":    "斗地主",
		"mahjong":     "麻将",
		"match3":      "消消乐",
		"drawguess":   "你画我猜",
		"minesweeper": "扫雷",
		"spider":      "蜘蛛纸牌",
		"parkour":     "天天酷跑",
		"bomberman":   "Q版泡泡堂",
		"goldminer":   "黄金矿工",
		"fireice":     "森林冰火人",
		"tankbattle":  "经典坦克大战",
		"pvz":         "植物大战僵尸",
		"slither":     "贪吃蛇大作战",
	}
)

type arcadeHelperConfig struct {
	Round         int64
	Day           int64
	Week          int64
	UnlockWins    int64
	UnlockBalance int64
	GameKey       string
	Label         string
}

var arcadeHelperConfigs = map[string]arcadeHelperConfig{
	"doudizhu_tracker": {
		Round:         30,
		Day:           120,
		Week:          600,
		UnlockWins:    20,
		UnlockBalance: 1500,
		GameKey:       "doudizhu",
		Label:         "斗地主记牌器",
	},
	"mahjong_helper": {
		Round:         40,
		Day:           150,
		Week:          700,
		UnlockWins:    20,
		UnlockBalance: 1500,
		GameKey:       "mahjong",
		Label:         "麻将听牌助手",
	},
}

type arcadeAchievementDef struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Desc   string `json:"desc"`
	Reward int64  `json:"reward"`
}

var arcadeAchievements = []arcadeAchievementDef{
	{ID: "win_5", Title: "小试牛刀", Desc: "累计赢得 5 局游戏", Reward: 100},
	{ID: "win_20", Title: "摸鱼达人", Desc: "累计赢得 20 局游戏", Reward: 260},
	{ID: "win_50", Title: "工位常胜将军", Desc: "累计赢得 50 局游戏", Reward: 800},
	{ID: "streak_3", Title: "三连胜", Desc: "达成 3 局连胜", Reward: 150},
	{ID: "streak_5", Title: "五连超神", Desc: "达成 5 局连胜", Reward: 320},
	{ID: "first_online", Title: "初入江湖", Desc: "完成首场局域网联机对局", Reward: 120},
	{ID: "first_repay", Title: "有借有还", Desc: "首次按时归还好友云豆借款", Reward: 180},
}

var arcadeAchievementSet = func() map[string]bool {
	m := make(map[string]bool, len(arcadeAchievements))
	for _, item := range arcadeAchievements {
		m[item.ID] = true
	}
	return m
}()

type arcadePublicUser struct {
	ID          string `json:"id"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Avatar      string `json:"avatar"`
}

type arcadeWallet struct {
	Balance           int64            `json:"balance"`
	StarterGranted    bool             `json:"starterGranted"`
	MigratedFromLocal bool             `json:"migratedFromLocal"`
	LastCheckInDate   string           `json:"lastCheckInDate"`
	CheckInStreak     int64            `json:"checkInStreak"`
	DailySoloEarned   int64            `json:"dailySoloEarned"`
	DailySoloDate     string           `json:"dailySoloDate"`
	CurrentStreak     int64            `json:"currentStreak"`
	BestStreak        int64            `json:"bestStreak"`
	TotalWins         int64            `json:"totalWins"`
	TotalLosses       int64            `json:"totalLosses"`
	TotalDraws        int64            `json:"totalDraws"`
	OnlineMatches     int64            `json:"onlineMatches"`
	RepaidOnTimeCount int64            `json:"repaidOnTimeCount"`
	UnlockedPermanent map[string]bool  `json:"unlockedPermanent"`
	TempFeatures      map[string]int64 `json:"tempFeatures"`
	RoundFeatures     map[string]int64 `json:"roundFeatures"`
	Achievements      []string         `json:"achievements"`
}

type arcadeLedgerItem struct {
	ID           string `json:"id"`
	TS           int64  `json:"ts"`
	Delta        int64  `json:"delta"`
	Label        string `json:"label"`
	Kind         string `json:"kind"`
	BalanceAfter int64  `json:"balanceAfter"`
}

type arcadeGameStat struct {
	Wins         int64 `json:"wins"`
	Losses       int64 `json:"losses"`
	Draws        int64 `json:"draws"`
	BestScore    int64 `json:"bestScore"`
	LastPlayedAt int64 `json:"lastPlayedAt"`
}

type arcadeRecentMatch struct {
	ID       string `json:"id"`
	Game     string `json:"game"`
	Title    string `json:"title"`
	Outcome  string `json:"outcome"`
	Score    int64  `json:"score"`
	PlayedAt int64  `json:"playedAt"`
}

type arcadeStatsPayload struct {
	ByGame map[string]arcadeGameStat `json:"byGame"`
	Recent []arcadeRecentMatch       `json:"recent"`
}

type arcadeLoanView struct {
	ID              string `json:"id"`
	BorrowerUserID  string `json:"borrowerUserId"`
	LenderUserID    string `json:"lenderUserId"`
	BorrowerName    string `json:"borrowerName"`
	LenderName      string `json:"lenderName"`
	BorrowerAvatar  string `json:"borrowerAvatar"`
	LenderAvatar    string `json:"lenderAvatar"`
	Amount          int64  `json:"amount"`
	PrincipalRepaid int64  `json:"principalRepaid"`
	InterestRate    int64  `json:"interestRate"`
	TotalDue        int64  `json:"totalDue"`
	Remaining       int64  `json:"remaining"`
	RepayMode       string `json:"repayMode"`
	RepayDays       int64  `json:"repayDays"`
	RepayRounds     int64  `json:"repayRounds"`
	RoundsElapsed   int64  `json:"roundsElapsed"`
	DueAt           *int64 `json:"dueAt"`
	Status          string `json:"status"`
	Overdue         bool   `json:"overdue"`
	Note            string `json:"note"`
	CreatedAt       int64  `json:"createdAt"`
	UpdatedAt       int64  `json:"updatedAt"`
	DecidedAt       *int64 `json:"decidedAt"`
	SettledAt       *int64 `json:"settledAt"`
}

type arcadeMatchRecord struct {
	ID         string  `json:"id"`
	UserID     string  `json:"userId"`
	GameKey    string  `json:"gameKey"`
	Mode       string  `json:"mode"`
	Difficulty string  `json:"difficulty"`
	Outcome    *string `json:"outcome"`
	Score      int64   `json:"score"`
	IsLandlord bool    `json:"isLandlord"`
	Delta      int64   `json:"delta"`
	Status     string  `json:"status"`
	RoomRef    string  `json:"roomRef"`
	StartedAt  int64   `json:"startedAt"`
	SettledAt  *int64  `json:"settledAt"`
}

type arcadeLeaderboardEntry struct {
	Rank         int     `json:"rank"`
	UserID       string  `json:"userId"`
	Username     string  `json:"username"`
	DisplayName  string  `json:"displayName"`
	Avatar       string  `json:"avatar"`
	IsSelf       bool    `json:"isSelf"`
	HasWallet    bool    `json:"hasWallet"`
	Balance      int64   `json:"balance"`
	Wins         int64   `json:"wins"`
	Losses       int64   `json:"losses"`
	Draws        int64   `json:"draws"`
	GamesPlayed  int64   `json:"gamesPlayed"`
	WinRate      float64 `json:"winRate"`
	BestScore    int64   `json:"bestScore"`
	LastPlayedAt int64   `json:"lastPlayedAt"`
}

func (a *App) registerArcadeCloud(m *http.ServeMux) {
	rt := func(pattern string, h http.HandlerFunc) {
		a.route(m, pattern, "", func(w http.ResponseWriter, r *http.Request) {
			if isCloudMode() {
				fail(w, 404, "官网云端暂未启用摸鱼云存档")
				return
			}
			h(w, r)
		})
	}
	rt("GET /api/arcade/bootstrap", a.arcadeBootstrapHTTP)
	rt("POST /api/arcade/init", a.arcadeInitHTTP)
	rt("POST /api/arcade/migrate", a.arcadeMigrateHTTP)
	rt("POST /api/arcade/checkin", a.arcadeCheckInHTTP)
	rt("POST /api/arcade/matches/start", a.arcadeMatchStartHTTP)
	rt("POST /api/arcade/matches/{id}/settle", a.arcadeMatchSettleHTTP)
	rt("POST /api/arcade/coop-stage", a.arcadeCoopStageHTTP)
	rt("POST /api/arcade/helpers/redeem", a.arcadeHelperRedeemHTTP)
	rt("POST /api/arcade/undo", a.arcadeUndoHTTP)
	rt("GET /api/arcade/loans", a.arcadeLoansListHTTP)
	rt("GET /api/arcade/directory", a.arcadeDirectoryHTTP)
	rt("POST /api/arcade/loans", a.arcadeLoanCreateHTTP)
	rt("POST /api/arcade/loans/{id}/decision", a.arcadeLoanDecisionHTTP)
	rt("POST /api/arcade/loans/{id}/repay", a.arcadeLoanRepayHTTP)
	rt("POST /api/arcade/loans/{id}/extend", a.arcadeLoanExtendHTTP)
	rt("POST /api/arcade/loans/{id}/forgive", a.arcadeLoanForgiveHTTP)
	rt("GET /api/arcade/leaderboard", a.arcadeLeaderboardHTTP)
}

func arcadeTodayKey(t time.Time) string {
	return t.In(arcadeCST).Format("2006-01-02")
}

func arcadeYesterdayKey(t time.Time) string {
	return t.In(arcadeCST).AddDate(0, 0, -1).Format("2006-01-02")
}

func arcadeGameTitle(gameKey string) string {
	if title, ok := arcadeGameTitles[gameKey]; ok {
		return title
	}
	return gameKey
}

func arcadeTrimRunes(s string, max int) string {
	s = strings.TrimSpace(s)
	r := []rune(s)
	if len(r) > max {
		return string(r[:max])
	}
	return s
}

func arcadeCleanIdemKey(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > arcadeMaxIdempotencyKeyLen {
		return s[:arcadeMaxIdempotencyKeyLen]
	}
	return s
}

func arcadeDecodeBody(w http.ResponseWriter, r *http.Request, dst any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, arcadeMaxBodyBytes)
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(dst); err != nil {
		if errors.Is(err, io.EOF) {
			return true
		}
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			fail(w, 413, "请求体超出大小限制")
			return false
		}
		fail(w, 400, "请求参数无效")
		return false
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		fail(w, 400, "请求只能包含一个 JSON 对象")
		return false
	}
	return true
}

func newEmptyArcadeWallet(today string) *arcadeWallet {
	return &arcadeWallet{
		Balance:           arcadeInitialBeans,
		StarterGranted:    true,
		DailySoloDate:     today,
		UnlockedPermanent: map[string]bool{},
		TempFeatures:      map[string]int64{},
		RoundFeatures:     map[string]int64{},
		Achievements:      []string{},
	}
}

func normalizeArcadeWallet(w *arcadeWallet) {
	if w.UnlockedPermanent == nil {
		w.UnlockedPermanent = map[string]bool{}
	}
	if w.TempFeatures == nil {
		w.TempFeatures = map[string]int64{}
	}
	if w.RoundFeatures == nil {
		w.RoundFeatures = map[string]int64{}
	}
	if w.Achievements == nil {
		w.Achievements = []string{}
	}
}

func ensureDailySoloWindow(w *arcadeWallet, today string) {
	if w.DailySoloDate != today {
		w.DailySoloDate = today
		w.DailySoloEarned = 0
	}
}

func loadArcadeWallet(ctx context.Context, q queryer, userID string) (*arcadeWallet, bool, error) {
	var (
		w                                           arcadeWallet
		starter, migrated                           int
		unlockedJSON, tempJSON, roundJSON, achJSON  string
	)
	err := q.QueryRowContext(ctx, `
		SELECT balance, starter_granted, migrated_from_local, last_checkin_date, checkin_streak,
		       daily_solo_earned, daily_solo_date, current_streak, best_streak,
		       total_wins, total_losses, total_draws, online_matches, repaid_on_time_count,
		       unlocked_features_json, temp_features_json, round_features_json, achievements_json
		FROM arcade_wallets
		WHERE user_id = ?`, userID).Scan(
		&w.Balance, &starter, &migrated, &w.LastCheckInDate, &w.CheckInStreak,
		&w.DailySoloEarned, &w.DailySoloDate, &w.CurrentStreak, &w.BestStreak,
		&w.TotalWins, &w.TotalLosses, &w.TotalDraws, &w.OnlineMatches, &w.RepaidOnTimeCount,
		&unlockedJSON, &tempJSON, &roundJSON, &achJSON,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	w.StarterGranted = starter != 0
	w.MigratedFromLocal = migrated != 0
	_ = json.Unmarshal([]byte(unlockedJSON), &w.UnlockedPermanent)
	_ = json.Unmarshal([]byte(tempJSON), &w.TempFeatures)
	_ = json.Unmarshal([]byte(roundJSON), &w.RoundFeatures)
	_ = json.Unmarshal([]byte(achJSON), &w.Achievements)
	normalizeArcadeWallet(&w)
	return &w, true, nil
}

func saveArcadeWallet(ctx context.Context, tx queryer, userID string, w *arcadeWallet, nowMS int64) error {
	normalizeArcadeWallet(w)
	unlockedJSON, err := json.Marshal(w.UnlockedPermanent)
	if err != nil {
		return err
	}
	tempJSON, err := json.Marshal(w.TempFeatures)
	if err != nil {
		return err
	}
	roundJSON, err := json.Marshal(w.RoundFeatures)
	if err != nil {
		return err
	}
	achJSON, err := json.Marshal(w.Achievements)
	if err != nil {
		return err
	}
	starter, migrated := 0, 0
	if w.StarterGranted {
		starter = 1
	}
	if w.MigratedFromLocal {
		migrated = 1
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO arcade_wallets(
			user_id, balance, starter_granted, migrated_from_local, last_checkin_date, checkin_streak,
			daily_solo_earned, daily_solo_date, current_streak, best_streak,
			total_wins, total_losses, total_draws, online_matches, repaid_on_time_count,
			unlocked_features_json, temp_features_json, round_features_json, achievements_json, updated_at
		) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
		ON CONFLICT(user_id) DO UPDATE SET
			balance = excluded.balance,
			starter_granted = excluded.starter_granted,
			migrated_from_local = excluded.migrated_from_local,
			last_checkin_date = excluded.last_checkin_date,
			checkin_streak = excluded.checkin_streak,
			daily_solo_earned = excluded.daily_solo_earned,
			daily_solo_date = excluded.daily_solo_date,
			current_streak = excluded.current_streak,
			best_streak = excluded.best_streak,
			total_wins = excluded.total_wins,
			total_losses = excluded.total_losses,
			total_draws = excluded.total_draws,
			online_matches = excluded.online_matches,
			repaid_on_time_count = excluded.repaid_on_time_count,
			unlocked_features_json = excluded.unlocked_features_json,
			temp_features_json = excluded.temp_features_json,
			round_features_json = excluded.round_features_json,
			achievements_json = excluded.achievements_json,
			updated_at = excluded.updated_at`,
		userID, w.Balance, starter, migrated, w.LastCheckInDate, w.CheckInStreak,
		w.DailySoloEarned, w.DailySoloDate, w.CurrentStreak, w.BestStreak,
		w.TotalWins, w.TotalLosses, w.TotalDraws, w.OnlineMatches, w.RepaidOnTimeCount,
		string(unlockedJSON), string(tempJSON), string(roundJSON), string(achJSON), nowMS)
	return err
}

func appendArcadeLedger(ctx context.Context, tx queryer, userID, idemKey string, delta, balanceAfter int64, kind, label string, meta map[string]any, nowMS int64) error {
	metaJSON := "{}"
	if len(meta) > 0 {
		if raw, err := json.Marshal(meta); err == nil {
			metaJSON = string(raw)
		}
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO arcade_ledger(id, user_id, idempotency_key, delta, balance_after, kind, label, meta_json, created_at)
		VALUES(?,?,?,?,?,?,?,?,?)`,
		newID(), userID, nullString(idemKey), delta, balanceAfter, kind, label, metaJSON, nowMS)
	return err
}

func findArcadeLedgerByIdem(ctx context.Context, q queryer, userID, idemKey string) (*arcadeLedgerItem, string, bool, error) {
	if idemKey == "" {
		return nil, "", false, nil
	}
	var item arcadeLedgerItem
	var metaJSON string
	err := q.QueryRowContext(ctx, `
		SELECT id, created_at, delta, label, kind, balance_after, meta_json
		FROM arcade_ledger
		WHERE user_id = ? AND idempotency_key = ?`, userID, idemKey).
		Scan(&item.ID, &item.TS, &item.Delta, &item.Label, &item.Kind, &item.BalanceAfter, &metaJSON)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, "", false, nil
	}
	if err != nil {
		return nil, "", false, err
	}
	return &item, metaJSON, true, nil
}

func ensureArcadeWalletTx(ctx context.Context, tx queryer, userID string, now time.Time) (*arcadeWallet, bool, error) {
	w, exists, err := loadArcadeWallet(ctx, tx, userID)
	if err != nil {
		return nil, false, err
	}
	if exists {
		return w, false, nil
	}
	nowMS := ms(now)
	w = newEmptyArcadeWallet(arcadeTodayKey(now))
	if err := saveArcadeWallet(ctx, tx, userID, w, nowMS); err != nil {
		return nil, false, err
	}
	if err := appendArcadeLedger(ctx, tx, userID, "", arcadeInitialBeans, w.Balance, "starter", "新手启动云豆", nil, nowMS); err != nil {
		return nil, false, err
	}
	return w, true, nil
}

func loadArcadeHistory(ctx context.Context, q queryer, userID string) ([]arcadeLedgerItem, error) {
	rows, err := q.QueryContext(ctx, `
		SELECT id, created_at, delta, label, kind, balance_after
		FROM arcade_ledger
		WHERE user_id = ?
		ORDER BY created_at DESC, rowid DESC
		LIMIT ?`, userID, arcadeHistoryLimit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]arcadeLedgerItem, 0)
	for rows.Next() {
		var it arcadeLedgerItem
		if err := rows.Scan(&it.ID, &it.TS, &it.Delta, &it.Label, &it.Kind, &it.BalanceAfter); err != nil {
			return nil, err
		}
		items = append(items, it)
	}
	return items, rows.Err()
}

func loadArcadeStats(ctx context.Context, q queryer, userID string) (arcadeStatsPayload, error) {
	out := arcadeStatsPayload{
		ByGame: map[string]arcadeGameStat{},
		Recent: make([]arcadeRecentMatch, 0),
	}
	rows, err := q.QueryContext(ctx, `
		SELECT game_key, wins, losses, draws, best_score, last_played_at
		FROM arcade_stats
		WHERE user_id = ?`, userID)
	if err != nil {
		return out, err
	}
	for rows.Next() {
		var gameKey string
		var st arcadeGameStat
		if err := rows.Scan(&gameKey, &st.Wins, &st.Losses, &st.Draws, &st.BestScore, &st.LastPlayedAt); err != nil {
			rows.Close()
			return out, err
		}
		out.ByGame[gameKey] = st
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return out, err
	}
	rows.Close()

	mRows, err := q.QueryContext(ctx, `
		SELECT id, game_key, COALESCE(outcome, ''), score, COALESCE(settled_at, started_at)
		FROM arcade_matches
		WHERE user_id = ? AND status = 'settled'
		ORDER BY COALESCE(settled_at, started_at) DESC, rowid DESC
		LIMIT ?`, userID, arcadeRecentMatchesLimit)
	if err != nil {
		return out, err
	}
	defer mRows.Close()
	for mRows.Next() {
		var rec arcadeRecentMatch
		if err := mRows.Scan(&rec.ID, &rec.Game, &rec.Outcome, &rec.Score, &rec.PlayedAt); err != nil {
			return out, err
		}
		rec.Title = arcadeGameTitle(rec.Game)
		out.Recent = append(out.Recent, rec)
	}
	return out, mRows.Err()
}

func (a *App) activeUserDirectory(ctx context.Context, q queryer) ([]arcadePublicUser, map[string]arcadePublicUser, error) {
	a.store.mu.RLock()
	users := append([]User(nil), a.store.state.Users...)
	a.store.mu.RUnlock()

	lifecycle := map[string]string{}
	rows, err := q.QueryContext(ctx, `SELECT user_id, state FROM account_lifecycle`)
	if err != nil {
		return nil, nil, err
	}
	for rows.Next() {
		var uid, state string
		if err := rows.Scan(&uid, &state); err != nil {
			rows.Close()
			return nil, nil, err
		}
		lifecycle[uid] = state
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, nil, err
	}
	rows.Close()

	dir := make([]arcadePublicUser, 0, len(users))
	byID := make(map[string]arcadePublicUser, len(users))
	for _, u := range users {
		if u.Disabled {
			continue
		}
		if st, ok := lifecycle[u.ID]; ok && (st == "disabled" || st == "deleted") {
			continue
		}
		display := strings.TrimSpace(u.Name)
		if display == "" {
			display = u.Username
		}
		pub := arcadePublicUser{
			ID:          u.ID,
			Username:    u.Username,
			DisplayName: display,
			Avatar:      u.Avatar,
		}
		dir = append(dir, pub)
		byID[pub.ID] = pub
	}
	sort.Slice(dir, func(i, j int) bool {
		if dir[i].DisplayName != dir[j].DisplayName {
			return dir[i].DisplayName < dir[j].DisplayName
		}
		if dir[i].Username != dir[j].Username {
			return dir[i].Username < dir[j].Username
		}
		return dir[i].ID < dir[j].ID
	})
	return dir, byID, nil
}

func arcadePublicUserOf(u User) arcadePublicUser {
	display := strings.TrimSpace(u.Name)
	if display == "" {
		display = u.Username
	}
	return arcadePublicUser{
		ID:          u.ID,
		Username:    u.Username,
		DisplayName: display,
		Avatar:      u.Avatar,
	}
}

func (a *App) allUsersDisplayMap(ctx context.Context, q queryer) map[string]arcadePublicUser {
	a.store.mu.RLock()
	users := append([]User(nil), a.store.state.Users...)
	a.store.mu.RUnlock()
	out := make(map[string]arcadePublicUser, len(users))
	for _, u := range users {
		out[u.ID] = arcadePublicUserOf(u)
	}
	rows, err := q.QueryContext(ctx, `SELECT user_id, display_name FROM account_lifecycle`)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var uid, dn string
			if err := rows.Scan(&uid, &dn); err == nil {
				if cur, ok := out[uid]; ok {
					if cur.DisplayName == "" && strings.TrimSpace(dn) != "" {
						cur.DisplayName = strings.TrimSpace(dn)
						out[uid] = cur
					}
				} else {
					label := strings.TrimSpace(dn)
					if label == "" {
						label = uid
					}
					out[uid] = arcadePublicUser{ID: uid, Username: uid, DisplayName: label}
				}
			}
		}
	}
	return out
}

func arcadeLoanTotalDue(amount, interestRate int64) int64 {
	if amount <= 0 {
		return 0
	}
	return (amount*(100+interestRate) + 99) / 100
}

func arcadeLoanIsOverdue(status, repayMode string, dueAt sql.NullInt64, roundsElapsed, repayRounds, nowMS int64) bool {
	if status != "active" {
		return false
	}
	if repayMode == "days" {
		return dueAt.Valid && nowMS > dueAt.Int64
	}
	if repayMode == "rounds" {
		return roundsElapsed > repayRounds
	}
	return false
}

func hasOverdueLoan(ctx context.Context, q queryer, userID string, nowMS int64) (bool, error) {
	var count int
	err := q.QueryRowContext(ctx, `
		SELECT COUNT(1) FROM arcade_loans
		WHERE borrower_user_id = ? AND status = 'active'
		  AND (
		      (repay_mode = 'days' AND due_at IS NOT NULL AND ? > due_at)
		      OR (repay_mode = 'rounds' AND rounds_elapsed > repay_rounds)
		  )`, userID, nowMS).Scan(&count)
	return count > 0, err
}

func nullInt64Ptr(v sql.NullInt64) *int64 {
	if !v.Valid {
		return nil
	}
	n := v.Int64
	return &n
}

func (a *App) loadArcadeLoans(ctx context.Context, q queryer, userID string, nowMS int64) ([]arcadeLoanView, error) {
	users := a.allUsersDisplayMap(ctx, q)
	rows, err := q.QueryContext(ctx, `
		SELECT id, borrower_user_id, lender_user_id, amount, principal_repaid, interest_rate,
		       repay_mode, repay_days, repay_rounds, rounds_elapsed, due_at, status, note,
		       created_at, updated_at, decided_at, settled_at
		FROM arcade_loans
		WHERE borrower_user_id = ? OR lender_user_id = ?
		ORDER BY updated_at DESC, created_at DESC`, userID, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	loans := make([]arcadeLoanView, 0)
	for rows.Next() {
		var lv arcadeLoanView
		var dueAt, decidedAt, settledAt sql.NullInt64
		if err := rows.Scan(
			&lv.ID, &lv.BorrowerUserID, &lv.LenderUserID, &lv.Amount, &lv.PrincipalRepaid, &lv.InterestRate,
			&lv.RepayMode, &lv.RepayDays, &lv.RepayRounds, &lv.RoundsElapsed, &dueAt, &lv.Status, &lv.Note,
			&lv.CreatedAt, &lv.UpdatedAt, &decidedAt, &settledAt,
		); err != nil {
			return nil, err
		}
		if b, ok := users[lv.BorrowerUserID]; ok {
			lv.BorrowerName = b.DisplayName
			lv.BorrowerAvatar = b.Avatar
		} else {
			lv.BorrowerName = lv.BorrowerUserID
		}
		if l, ok := users[lv.LenderUserID]; ok {
			lv.LenderName = l.DisplayName
			lv.LenderAvatar = l.Avatar
		} else {
			lv.LenderName = lv.LenderUserID
		}
		lv.TotalDue = arcadeLoanTotalDue(lv.Amount, lv.InterestRate)
		if lv.TotalDue > lv.PrincipalRepaid {
			lv.Remaining = lv.TotalDue - lv.PrincipalRepaid
		}
		lv.DueAt = nullInt64Ptr(dueAt)
		lv.DecidedAt = nullInt64Ptr(decidedAt)
		lv.SettledAt = nullInt64Ptr(settledAt)
		lv.Overdue = arcadeLoanIsOverdue(lv.Status, lv.RepayMode, dueAt, lv.RoundsElapsed, lv.RepayRounds, nowMS)
		loans = append(loans, lv)
	}
	return loans, rows.Err()
}

func (a *App) loadArcadeLoanByID(ctx context.Context, q queryer, loanID string, nowMS int64) (*arcadeLoanView, error) {
	users := a.allUsersDisplayMap(ctx, q)
	var lv arcadeLoanView
	var dueAt, decidedAt, settledAt sql.NullInt64
	err := q.QueryRowContext(ctx, `
		SELECT id, borrower_user_id, lender_user_id, amount, principal_repaid, interest_rate,
		       repay_mode, repay_days, repay_rounds, rounds_elapsed, due_at, status, note,
		       created_at, updated_at, decided_at, settled_at
		FROM arcade_loans
		WHERE id = ?`, loanID).Scan(
		&lv.ID, &lv.BorrowerUserID, &lv.LenderUserID, &lv.Amount, &lv.PrincipalRepaid, &lv.InterestRate,
		&lv.RepayMode, &lv.RepayDays, &lv.RepayRounds, &lv.RoundsElapsed, &dueAt, &lv.Status, &lv.Note,
		&lv.CreatedAt, &lv.UpdatedAt, &decidedAt, &settledAt,
	)
	if err != nil {
		return nil, err
	}
	if b, ok := users[lv.BorrowerUserID]; ok {
		lv.BorrowerName = b.DisplayName
		lv.BorrowerAvatar = b.Avatar
	} else {
		lv.BorrowerName = lv.BorrowerUserID
	}
	if l, ok := users[lv.LenderUserID]; ok {
		lv.LenderName = l.DisplayName
		lv.LenderAvatar = l.Avatar
	} else {
		lv.LenderName = lv.LenderUserID
	}
	lv.TotalDue = arcadeLoanTotalDue(lv.Amount, lv.InterestRate)
	if lv.TotalDue > lv.PrincipalRepaid {
		lv.Remaining = lv.TotalDue - lv.PrincipalRepaid
	}
	lv.DueAt = nullInt64Ptr(dueAt)
	lv.DecidedAt = nullInt64Ptr(decidedAt)
	lv.SettledAt = nullInt64Ptr(settledAt)
	lv.Overdue = arcadeLoanIsOverdue(lv.Status, lv.RepayMode, dueAt, lv.RoundsElapsed, lv.RepayRounds, nowMS)
	return &lv, nil
}

func evaluateArcadeAchievementsTx(ctx context.Context, tx queryer, userID string, w *arcadeWallet, nowMS int64) ([]arcadeAchievementDef, error) {
	owned := make(map[string]bool, len(w.Achievements))
	for _, id := range w.Achievements {
		owned[id] = true
	}
	unlocked := make([]arcadeAchievementDef, 0)
	for _, def := range arcadeAchievements {
		if owned[def.ID] {
			continue
		}
		met := false
		switch def.ID {
		case "win_5":
			met = w.TotalWins >= 5
		case "win_20":
			met = w.TotalWins >= 20
		case "win_50":
			met = w.TotalWins >= 50
		case "streak_3":
			met = w.CurrentStreak >= 3 || w.BestStreak >= 3
		case "streak_5":
			met = w.CurrentStreak >= 5 || w.BestStreak >= 5
		case "first_online":
			met = w.OnlineMatches >= 1
		case "first_repay":
			met = w.RepaidOnTimeCount >= 1
		}
		if !met {
			continue
		}
		owned[def.ID] = true
		w.Achievements = append(w.Achievements, def.ID)
		w.Balance += def.Reward
		if err := appendArcadeLedger(ctx, tx, userID, "", def.Reward, w.Balance, "achievement", "成就奖励："+def.Title, map[string]any{"achievementId": def.ID}, nowMS); err != nil {
			return nil, err
		}
		unlocked = append(unlocked, def)
	}
	return unlocked, nil
}

func evaluateArcadePermanentUnlocksTx(ctx context.Context, tx queryer, userID string, w *arcadeWallet) ([]string, error) {
	newly := make([]string, 0)
	for _, feat := range []string{"doudizhu_tracker", "mahjong_helper"} {
		if w.UnlockedPermanent[feat] {
			continue
		}
		cfg := arcadeHelperConfigs[feat]
		var wins int64
		err := tx.QueryRowContext(ctx, `SELECT wins FROM arcade_stats WHERE user_id = ? AND game_key = ?`, userID, cfg.GameKey).Scan(&wins)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		if wins >= cfg.UnlockWins && w.Balance >= cfg.UnlockBalance {
			w.UnlockedPermanent[feat] = true
			newly = append(newly, feat)
		}
	}
	return newly, nil
}

func (a *App) buildArcadeBootstrapPayload(ctx context.Context, q queryer, u User, now time.Time) (map[string]any, error) {
	nowMS := ms(now)
	wallet, exists, err := loadArcadeWallet(ctx, q, u.ID)
	if err != nil {
		return nil, err
	}
	history, err := loadArcadeHistory(ctx, q, u.ID)
	if err != nil {
		return nil, err
	}
	stats, err := loadArcadeStats(ctx, q, u.ID)
	if err != nil {
		return nil, err
	}
	loans, err := a.loadArcadeLoans(ctx, q, u.ID, nowMS)
	if err != nil {
		return nil, err
	}
	overdue, err := hasOverdueLoan(ctx, q, u.ID, nowMS)
	if err != nil {
		return nil, err
	}
	directory, _, err := a.activeUserDirectory(ctx, q)
	if err != nil {
		return nil, err
	}
	var walletOut any
	if exists {
		walletOut = wallet
	}
	return map[string]any{
		"user":           arcadePublicUserOf(u),
		"exists":         exists,
		"wallet":         walletOut,
		"history":        history,
		"stats":          stats,
		"loans":          loans,
		"hasOverdueLoan": overdue,
		"directory":      directory,
		"serverTime":     nowMS,
	}, nil
}

func clampInt64(v, minV, maxV int64) int64 {
	if v < minV {
		return minV
	}
	if v > maxV {
		return maxV
	}
	return v
}

func (a *App) arcadeBootstrapHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	payload, err := a.buildArcadeBootstrapPayload(r.Context(), a.collab.db, u, a.now())
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, 200, payload)
}

func (a *App) arcadeInitHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	now := a.now()
	var (
		created bool
		payload map[string]any
	)
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		_, c, err := ensureArcadeWalletTx(r.Context(), tx, u.ID, now)
		if err != nil {
			return err
		}
		created = c
		payload, err = a.buildArcadeBootstrapPayload(r.Context(), tx, u, now)
		return err
	})
	if err != nil {
		failErr(w, err)
		return
	}
	payload["created"] = created
	writeJSON(w, 200, payload)
}

func (a *App) arcadeMigrateHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		Economy *struct {
			Balance           *int64            `json:"balance"`
			LastCheckInDate   string            `json:"lastCheckInDate"`
			CheckInStreak     int64             `json:"checkInStreak"`
			DailySoloEarned   int64             `json:"dailySoloEarned"`
			DailySoloDate     string            `json:"dailySoloDate"`
			CurrentStreak     int64             `json:"currentStreak"`
			BestStreak        int64             `json:"bestStreak"`
			TotalWins         int64             `json:"totalWins"`
			TotalLosses       int64             `json:"totalLosses"`
			TotalDraws        int64             `json:"totalDraws"`
			OnlineMatches     int64             `json:"onlineMatches"`
			RepaidOnTimeCount int64             `json:"repaidOnTimeCount"`
			UnlockedPermanent map[string]bool   `json:"unlockedPermanent"`
			TempFeatures      map[string]int64  `json:"tempFeatures"`
			RoundFeatures     map[string]int64  `json:"roundFeatures"`
			Achievements      []string          `json:"achievements"`
		} `json:"economy"`
		Stats *struct {
			ByGame map[string]struct {
				Wins         int64 `json:"wins"`
				Losses       int64 `json:"losses"`
				Draws        int64 `json:"draws"`
				BestScore    int64 `json:"bestScore"`
				LastPlayedAt int64 `json:"lastPlayedAt"`
			} `json:"byGame"`
			Recent []struct {
				ID       string `json:"id"`
				Game     string `json:"game"`
				Outcome  string `json:"outcome"`
				Score    int64  `json:"score"`
				PlayedAt int64  `json:"playedAt"`
			} `json:"recent"`
		} `json:"stats"`
	}
	if !arcadeDecodeBody(w, r, &in) {
		return
	}

	now := a.now()
	nowMS := ms(now)
	today := arcadeTodayKey(now)
	var (
		conflictWallet *arcadeWallet
		payload        map[string]any
	)
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		existing, exists, err := loadArcadeWallet(r.Context(), tx, u.ID)
		if err != nil {
			return err
		}
		if exists {
			conflictWallet = existing
			return nil
		}

		wallet := newEmptyArcadeWallet(today)
		wallet.MigratedFromLocal = true
		if in.Economy != nil {
			ec := in.Economy
			if ec.Balance != nil {
				wallet.Balance = clampInt64(*ec.Balance, arcadeDebtLimit, arcadeMaxMigratedBalance)
			}
			if arcadeDateRe.MatchString(ec.LastCheckInDate) {
				wallet.LastCheckInDate = ec.LastCheckInDate
			}
			wallet.CheckInStreak = clampInt64(ec.CheckInStreak, 0, 7)
			if arcadeDateRe.MatchString(ec.DailySoloDate) && ec.DailySoloDate == today {
				wallet.DailySoloDate = today
				wallet.DailySoloEarned = clampInt64(ec.DailySoloEarned, 0, arcadeSoloDailyCap)
			}
			wallet.CurrentStreak = clampInt64(ec.CurrentStreak, 0, arcadeMaxMigratedCount)
			wallet.BestStreak = clampInt64(ec.BestStreak, 0, arcadeMaxMigratedCount)
			if wallet.BestStreak < wallet.CurrentStreak {
				wallet.BestStreak = wallet.CurrentStreak
			}
			wallet.TotalWins = clampInt64(ec.TotalWins, 0, arcadeMaxMigratedCount)
			wallet.TotalLosses = clampInt64(ec.TotalLosses, 0, arcadeMaxMigratedCount)
			wallet.TotalDraws = clampInt64(ec.TotalDraws, 0, arcadeMaxMigratedCount)
			wallet.OnlineMatches = clampInt64(ec.OnlineMatches, 0, arcadeMaxMigratedCount)
			wallet.RepaidOnTimeCount = clampInt64(ec.RepaidOnTimeCount, 0, arcadeMaxMigratedCount)

			for feat, unlocked := range ec.UnlockedPermanent {
				if unlocked {
					if _, ok := arcadeHelperConfigs[feat]; ok {
						wallet.UnlockedPermanent[feat] = true
					}
				}
			}
			maxExp := nowMS + 365*arcadeDayMS
			for feat, exp := range ec.TempFeatures {
				if _, ok := arcadeHelperConfigs[feat]; ok && exp > nowMS {
					wallet.TempFeatures[feat] = clampInt64(exp, nowMS, maxExp)
				}
			}
			for feat, count := range ec.RoundFeatures {
				if _, ok := arcadeHelperConfigs[feat]; ok && count > 0 {
					wallet.RoundFeatures[feat] = clampInt64(count, 1, 100)
				}
			}
			seenAch := map[string]bool{}
			for _, id := range ec.Achievements {
				if arcadeAchievementSet[id] && !seenAch[id] {
					seenAch[id] = true
					wallet.Achievements = append(wallet.Achievements, id)
				}
			}
		}

		if err := saveArcadeWallet(r.Context(), tx, u.ID, wallet, nowMS); err != nil {
			return err
		}
		if err := appendArcadeLedger(r.Context(), tx, u.ID, "", wallet.Balance, wallet.Balance, "migrate", "本地首次迁移", nil, nowMS); err != nil {
			return err
		}

		if in.Stats != nil {
			insertedGames := 0
			for gameKey, st := range in.Stats.ByGame {
				if insertedGames >= 50 {
					break
				}
				if !arcadeGameKeyRe.MatchString(gameKey) {
					continue
				}
				wins := clampInt64(st.Wins, 0, arcadeMaxMigratedCount)
				losses := clampInt64(st.Losses, 0, arcadeMaxMigratedCount)
				draws := clampInt64(st.Draws, 0, arcadeMaxMigratedCount)
				bestScore := clampInt64(st.BestScore, 0, arcadeMaxScore)
				lastPlayed := clampInt64(st.LastPlayedAt, 0, nowMS+arcadeDayMS)
				if lastPlayed == 0 {
					lastPlayed = nowMS
				}
				if _, err := tx.ExecContext(r.Context(), `
					INSERT INTO arcade_stats(user_id, game_key, wins, losses, draws, best_score, last_played_at)
					VALUES(?,?,?,?,?,?,?)
					ON CONFLICT(user_id, game_key) DO UPDATE SET
						wins = excluded.wins,
						losses = excluded.losses,
						draws = excluded.draws,
						best_score = excluded.best_score,
						last_played_at = excluded.last_played_at`,
					u.ID, gameKey, wins, losses, draws, bestScore, lastPlayed); err != nil {
					return err
				}
				insertedGames++
			}

			limit := len(in.Stats.Recent)
			if limit > arcadeRecentMatchesLimit {
				limit = arcadeRecentMatchesLimit
			}
			for i := 0; i < limit; i++ {
				rec := in.Stats.Recent[i]
				if !arcadeGameKeyRe.MatchString(rec.Game) {
					continue
				}
				if rec.Outcome != "win" && rec.Outcome != "loss" && rec.Outcome != "draw" {
					continue
				}
				playedAt := clampInt64(rec.PlayedAt, 0, nowMS+arcadeDayMS)
				if playedAt == 0 {
					playedAt = nowMS
				}
				score := clampInt64(rec.Score, 0, arcadeMaxScore)
				if _, err := tx.ExecContext(r.Context(), `
					INSERT INTO arcade_matches(
						id, user_id, game_key, mode, difficulty, outcome, score, is_landlord, delta, status, room_ref, started_at, settled_at
					) VALUES(?,?,?,'solo','standard',?,?,0,0,'settled','',?,?)`,
					newID(), u.ID, rec.Game, rec.Outcome, score, playedAt, playedAt); err != nil {
					return err
				}
			}
		}

		payload, err = a.buildArcadeBootstrapPayload(r.Context(), tx, u, now)
		return err
	})
	if err != nil {
		failErr(w, err)
		return
	}
	if conflictWallet != nil {
		writeJSON(w, 409, map[string]any{
			"error":  "云端账本已初始化",
			"exists": true,
			"wallet": conflictWallet,
		})
		return
	}
	writeJSON(w, 200, payload)
}

func (a *App) arcadeCheckInHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		IdempotencyKey string `json:"idempotencyKey"`
	}
	if !arcadeDecodeBody(w, r, &in) {
		return
	}
	idemKey := arcadeCleanIdemKey(in.IdempotencyKey)
	now := a.now()
	nowMS := ms(now)
	today := arcadeTodayKey(now)
	yesterday := arcadeYesterdayKey(now)

	var (
		alreadyChecked bool
		idempotent     bool
		day            int64
		beans          int64
		grantedTracker bool
		wallet         *arcadeWallet
		history        []arcadeLedgerItem
	)
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		wObj, _, err := ensureArcadeWalletTx(r.Context(), tx, u.ID, now)
		if err != nil {
			return err
		}
		if existingItem, metaJSON, found, err := findArcadeLedgerByIdem(r.Context(), tx, u.ID, idemKey); err != nil {
			return err
		} else if found {
			idempotent = true
			beans = existingItem.Delta
			var meta struct {
				Day            int64 `json:"day"`
				GrantedTracker bool  `json:"grantedTracker"`
			}
			_ = json.Unmarshal([]byte(metaJSON), &meta)
			day = meta.Day
			if day == 0 {
				day = wObj.CheckInStreak
			}
			grantedTracker = meta.GrantedTracker
			wallet = wObj
			history, err = loadArcadeHistory(r.Context(), tx, u.ID)
			return err
		}

		if wObj.LastCheckInDate == today {
			alreadyChecked = true
			day = wObj.CheckInStreak
			wallet = wObj
			history, err = loadArcadeHistory(r.Context(), tx, u.ID)
			return err
		}

		if wObj.LastCheckInDate == yesterday {
			if wObj.CheckInStreak >= 7 {
				day = 1
			} else {
				day = wObj.CheckInStreak + 1
			}
		} else {
			day = 1
		}
		beans = arcadeCheckInRewards[day-1]
		grantedTracker = day == 7

		wObj.LastCheckInDate = today
		wObj.CheckInStreak = day
		wObj.Balance += beans
		label := fmt.Sprintf("第 %d 天签到奖励", day)
		if grantedTracker {
			baseExp := nowMS
			if cur := wObj.TempFeatures["doudizhu_tracker"]; cur > baseExp {
				baseExp = cur
			}
			wObj.TempFeatures["doudizhu_tracker"] = baseExp + arcadeDayMS
			label = fmt.Sprintf("第 %d 天签到奖励（含记牌器24h）", day)
		}
		if err := saveArcadeWallet(r.Context(), tx, u.ID, wObj, nowMS); err != nil {
			return err
		}
		if err := appendArcadeLedger(r.Context(), tx, u.ID, idemKey, beans, wObj.Balance, "checkin", label, map[string]any{
			"day":            day,
			"grantedTracker": grantedTracker,
		}, nowMS); err != nil {
			return err
		}
		wallet = wObj
		history, err = loadArcadeHistory(r.Context(), tx, u.ID)
		return err
	})
	if err != nil {
		failErr(w, err)
		return
	}
	if alreadyChecked {
		writeJSON(w, 409, map[string]any{
			"ok":             false,
			"error":          "今日已签到，明天再来吧",
			"day":            day,
			"beans":          int64(0),
			"grantedTracker": false,
			"wallet":         wallet,
			"history":        history,
		})
		return
	}
	resp := map[string]any{
		"ok":             true,
		"day":            day,
		"beans":          beans,
		"grantedTracker": grantedTracker,
		"wallet":         wallet,
		"history":        history,
	}
	if idempotent {
		resp["idempotent"] = true
	}
	writeJSON(w, 200, resp)
}

func (a *App) arcadeMatchStartHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		GameKey    string `json:"gameKey"`
		Mode       string `json:"mode"`
		Difficulty string `json:"difficulty"`
		RoomRef    string `json:"roomRef"`
		Feature    string `json:"feature"`
	}
	if !arcadeDecodeBody(w, r, &in) {
		return
	}
	gameKey := strings.TrimSpace(in.GameKey)
	if !arcadeGameKeyRe.MatchString(gameKey) {
		fail(w, 400, "游戏标识无效")
		return
	}
	mode := strings.TrimSpace(in.Mode)
	if mode == "" {
		mode = "solo"
	}
	if mode != "solo" && mode != "online" && mode != "coop" {
		fail(w, 400, "对局模式无效")
		return
	}
	diff := strings.TrimSpace(in.Difficulty)
	if diff == "" {
		diff = "standard"
	}
	if _, ok := arcadeSoloWinRewards[diff]; !ok {
		diff = "standard"
	}
	roomRef := arcadeTrimRunes(in.RoomRef, 128)
	feature := strings.TrimSpace(in.Feature)
	now := a.now()
	nowMS := ms(now)
	matchID := newID()

	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		wObj, _, err := ensureArcadeWalletTx(r.Context(), tx, u.ID, now)
		if err != nil {
			return err
		}
		if feature != "" {
			if _, ok := arcadeHelperConfigs[feature]; ok {
				if !wObj.UnlockedPermanent[feature] && wObj.TempFeatures[feature] <= nowMS && wObj.RoundFeatures[feature] > 0 {
					nextCount := wObj.RoundFeatures[feature] - 1
					if nextCount > 0 {
						wObj.RoundFeatures[feature] = nextCount
					} else {
						delete(wObj.RoundFeatures, feature)
					}
					if err := saveArcadeWallet(r.Context(), tx, u.ID, wObj, nowMS); err != nil {
						return err
					}
				}
			}
		}
		_, err = tx.ExecContext(r.Context(), `
			INSERT INTO arcade_matches(
				id, user_id, game_key, mode, difficulty, outcome, score, is_landlord, delta, status, room_ref, started_at, settled_at
			) VALUES(?,?,?,?,?,NULL,0,0,0,'started',?,?,NULL)`,
			matchID, u.ID, gameKey, mode, diff, roomRef, nowMS)
		return err
	})
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{
		"matchId":    matchID,
		"startedAt":  nowMS,
		"serverTime": nowMS,
	})
}

func (a *App) arcadeMatchSettleHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	matchID := strings.TrimSpace(r.PathValue("id"))
	if matchID == "" {
		fail(w, 400, "缺少对局编号")
		return
	}
	var in struct {
		Outcome    string `json:"outcome"`
		Score      int64  `json:"score"`
		IsLandlord bool   `json:"isLandlord"`
		Coop       bool   `json:"coop"`
	}
	if !arcadeDecodeBody(w, r, &in) {
		return
	}
	if in.Outcome != "win" && in.Outcome != "loss" && in.Outcome != "draw" {
		fail(w, 400, "对局结果无效")
		return
	}
	score := clampInt64(in.Score, 0, arcadeMaxScore)
	now := a.now()
	nowMS := ms(now)
	today := arcadeTodayKey(now)

	var (
		notFound       bool
		aborted        bool
		alreadySettled bool
		delta          int64
		unlockedAch    []arcadeAchievementDef
		newlyFeatures  []string
		wallet         *arcadeWallet
		history        []arcadeLedgerItem
		stats          arcadeStatsPayload
		match          arcadeMatchRecord
		overdue        bool
	)
	unlockedAch = []arcadeAchievementDef{}
	newlyFeatures = []string{}

	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		var outcomeNull sql.NullString
		var settledNull sql.NullInt64
		var isLandlordInt int
		err := tx.QueryRowContext(r.Context(), `
			SELECT id, user_id, game_key, mode, difficulty, outcome, score, is_landlord, delta, status, room_ref, started_at, settled_at
			FROM arcade_matches
			WHERE id = ?`, matchID).Scan(
			&match.ID, &match.UserID, &match.GameKey, &match.Mode, &match.Difficulty,
			&outcomeNull, &match.Score, &isLandlordInt, &match.Delta, &match.Status, &match.RoomRef,
			&match.StartedAt, &settledNull,
		)
		if errors.Is(err, sql.ErrNoRows) {
			notFound = true
			return nil
		}
		if err != nil {
			return err
		}
		if match.UserID != u.ID {
			notFound = true
			return nil
		}
		if outcomeNull.Valid {
			v := outcomeNull.String
			match.Outcome = &v
		}
		match.IsLandlord = isLandlordInt != 0
		match.SettledAt = nullInt64Ptr(settledNull)

		if match.Status == "aborted" {
			aborted = true
			return nil
		}
		wObj, _, err := ensureArcadeWalletTx(r.Context(), tx, u.ID, now)
		if err != nil {
			return err
		}
		if match.Status == "settled" {
			alreadySettled = true
			delta = match.Delta
			wallet = wObj
			history, err = loadArcadeHistory(r.Context(), tx, u.ID)
			if err != nil {
				return err
			}
			stats, err = loadArcadeStats(r.Context(), tx, u.ID)
			if err != nil {
				return err
			}
			overdue, err = hasOverdueLoan(r.Context(), tx, u.ID, nowMS)
			return err
		}

		ensureDailySoloWindow(wObj, today)
		effectiveMode := match.Mode
		if in.Coop {
			effectiveMode = "coop"
		}
		if effectiveMode == "online" {
			wObj.OnlineMatches++
		}

		var winInc, lossInc, drawInc int64
		switch in.Outcome {
		case "win":
			wObj.TotalWins++
			wObj.CurrentStreak++
			if wObj.CurrentStreak > wObj.BestStreak {
				wObj.BestStreak = wObj.CurrentStreak
			}
			winInc = 1
		case "loss":
			wObj.TotalLosses++
			wObj.CurrentStreak = 0
			lossInc = 1
		case "draw":
			wObj.TotalDraws++
			drawInc = 1
		}

		if effectiveMode == "online" {
			mult := int64(1)
			if match.GameKey == "doudizhu" && in.IsLandlord {
				mult = arcadeDoudizhuLandlordMult
			}
			stake := arcadeOnlineBaseStake * mult
			if in.Outcome == "win" {
				delta = stake
			} else if in.Outcome == "loss" {
				target := wObj.Balance - stake
				if target < arcadeDebtLimit {
					target = arcadeDebtLimit
				}
				delta = target - wObj.Balance
			}
		} else if effectiveMode == "solo" && in.Outcome == "win" {
			base := arcadeSoloWinRewards[match.Difficulty]
			if base == 0 {
				base = arcadeSoloWinRewards["standard"]
			}
			remaining := arcadeSoloDailyCap - wObj.DailySoloEarned
			if remaining < 0 {
				remaining = 0
			}
			if base < remaining {
				delta = base
			} else {
				delta = remaining
			}
			wObj.DailySoloEarned += delta
		}

		wObj.Balance += delta
		if wObj.Balance < arcadeDebtLimit {
			wObj.Balance = arcadeDebtLimit
		}

		if delta != 0 {
			modeLabel := "单人"
			if effectiveMode == "online" {
				modeLabel = "联机"
			}
			resultLabel := "平局"
			if in.Outcome == "win" {
				resultLabel = "胜利"
			} else if in.Outcome == "loss" {
				resultLabel = "失利"
			}
			roleSuffix := ""
			if effectiveMode == "online" && match.GameKey == "doudizhu" {
				if in.IsLandlord {
					roleSuffix = "·地主"
				} else {
					roleSuffix = "·农民"
				}
			}
			label := fmt.Sprintf("%s%s（%s%s）", modeLabel, resultLabel, match.GameKey, roleSuffix)
			if err := appendArcadeLedger(r.Context(), tx, u.ID, "", delta, wObj.Balance, "match_"+effectiveMode, label, map[string]any{
				"matchId": match.ID,
				"gameKey": match.GameKey,
				"outcome": in.Outcome,
			}, nowMS); err != nil {
				return err
			}
		}

		// Update per-game stats before checking permanent unlock thresholds.
		if _, err := tx.ExecContext(r.Context(), `
			INSERT INTO arcade_stats(user_id, game_key, wins, losses, draws, best_score, last_played_at)
			VALUES(?,?,?,?,?,?,?)
			ON CONFLICT(user_id, game_key) DO UPDATE SET
				wins = arcade_stats.wins + excluded.wins,
				losses = arcade_stats.losses + excluded.losses,
				draws = arcade_stats.draws + excluded.draws,
				best_score = CASE WHEN excluded.best_score > arcade_stats.best_score THEN excluded.best_score ELSE arcade_stats.best_score END,
				last_played_at = excluded.last_played_at`,
			u.ID, match.GameKey, winInc, lossInc, drawInc, score, nowMS); err != nil {
			return err
		}

		unlockedAch, err = evaluateArcadeAchievementsTx(r.Context(), tx, u.ID, wObj, nowMS)
		if err != nil {
			return err
		}
		newlyFeatures, err = evaluateArcadePermanentUnlocksTx(r.Context(), tx, u.ID, wObj)
		if err != nil {
			return err
		}
		if err := saveArcadeWallet(r.Context(), tx, u.ID, wObj, nowMS); err != nil {
			return err
		}

		// Advance round-based loan counters for the borrower.
		if _, err := tx.ExecContext(r.Context(), `
			UPDATE arcade_loans
			SET rounds_elapsed = rounds_elapsed + 1, updated_at = ?
			WHERE borrower_user_id = ? AND status = 'active' AND repay_mode = 'rounds'`,
			nowMS, u.ID); err != nil {
			return err
		}

		isLandlordVal := 0
		if in.IsLandlord {
			isLandlordVal = 1
		}
		if _, err := tx.ExecContext(r.Context(), `
			UPDATE arcade_matches
			SET outcome = ?, score = ?, is_landlord = ?, delta = ?, status = 'settled', settled_at = ?, mode = ?
			WHERE id = ? AND user_id = ?`,
			in.Outcome, score, isLandlordVal, delta, nowMS, effectiveMode, match.ID, u.ID); err != nil {
			return err
		}
		outVal := in.Outcome
		match.Outcome = &outVal
		match.Score = score
		match.IsLandlord = in.IsLandlord
		match.Delta = delta
		match.Status = "settled"
		match.Mode = effectiveMode
		settledCopy := nowMS
		match.SettledAt = &settledCopy

		wallet = wObj
		history, err = loadArcadeHistory(r.Context(), tx, u.ID)
		if err != nil {
			return err
		}
		stats, err = loadArcadeStats(r.Context(), tx, u.ID)
		if err != nil {
			return err
		}
		overdue, err = hasOverdueLoan(r.Context(), tx, u.ID, nowMS)
		return err
	})
	if err != nil {
		failErr(w, err)
		return
	}
	if notFound {
		fail(w, 404, "对局记录不存在")
		return
	}
	if aborted {
		fail(w, 409, "对局已中止，无法结算")
		return
	}
	writeJSON(w, 200, map[string]any{
		"ok":                    true,
		"alreadySettled":        alreadySettled,
		"delta":                 delta,
		"unlockedAchievements":  unlockedAch,
		"newlyUnlockedFeatures": newlyFeatures,
		"wallet":                wallet,
		"history":               history,
		"stats":                 stats,
		"match":                 match,
		"hasOverdueLoan":        overdue,
	})
}

func (a *App) arcadeCoopStageHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		Stage          int64  `json:"stage"`
		IdempotencyKey string `json:"idempotencyKey"`
	}
	if !arcadeDecodeBody(w, r, &in) {
		return
	}
	if in.Stage < 1 || in.Stage > 99 {
		fail(w, 400, "关卡编号必须在 1 到 99 之间")
		return
	}
	idemKey := arcadeCleanIdemKey(in.IdempotencyKey)
	now := a.now()
	nowMS := ms(now)
	today := arcadeTodayKey(now)

	var (
		delta   int64
		wallet  *arcadeWallet
		history []arcadeLedgerItem
	)
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		wObj, _, err := ensureArcadeWalletTx(r.Context(), tx, u.ID, now)
		if err != nil {
			return err
		}
		if existing, _, found, err := findArcadeLedgerByIdem(r.Context(), tx, u.ID, idemKey); err != nil {
			return err
		} else if found {
			delta = existing.Delta
			wallet = wObj
			history, err = loadArcadeHistory(r.Context(), tx, u.ID)
			return err
		}

		ensureDailySoloWindow(wObj, today)
		reward := 4 + in.Stage/3
		if reward > 10 {
			reward = 10
		}
		remaining := arcadeSoloDailyCap - wObj.DailySoloEarned
		if remaining < 0 {
			remaining = 0
		}
		if reward < remaining {
			delta = reward
		} else {
			delta = remaining
		}
		if delta > 0 {
			wObj.DailySoloEarned += delta
			wObj.Balance += delta
			if err := saveArcadeWallet(r.Context(), tx, u.ID, wObj, nowMS); err != nil {
				return err
			}
			if err := appendArcadeLedger(r.Context(), tx, u.ID, idemKey, delta, wObj.Balance, "coop_stage", fmt.Sprintf("合作第 %d 关守鹰奖励", in.Stage), map[string]any{"stage": in.Stage}, nowMS); err != nil {
				return err
			}
		}
		wallet = wObj
		history, err = loadArcadeHistory(r.Context(), tx, u.ID)
		return err
	})
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{
		"ok":      true,
		"delta":   delta,
		"wallet":  wallet,
		"history": history,
	})
}

func (a *App) arcadeHelperRedeemHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		Feature        string `json:"feature"`
		Plan           string `json:"plan"`
		MatchKey       string `json:"matchKey"`
		IdempotencyKey string `json:"idempotencyKey"`
	}
	if !arcadeDecodeBody(w, r, &in) {
		return
	}
	cfg, ok := arcadeHelperConfigs[in.Feature]
	if !ok {
		fail(w, 400, "不支持的辅助功能")
		return
	}
	var cost int64
	var planLabel string
	switch in.Plan {
	case "round":
		cost = cfg.Round
		planLabel = "单局体验"
	case "day":
		cost = cfg.Day
		planLabel = "24小时"
	case "week":
		cost = cfg.Week
		planLabel = "7天"
	default:
		fail(w, 400, "兑换时长无效")
		return
	}
	idemKey := arcadeCleanIdemKey(in.IdempotencyKey)
	matchKey := arcadeTrimRunes(in.MatchKey, 128)
	now := a.now()
	nowMS := ms(now)

	var (
		errCode int
		errMsg  string
		wallet  *arcadeWallet
		history []arcadeLedgerItem
	)
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		wObj, _, err := ensureArcadeWalletTx(r.Context(), tx, u.ID, now)
		if err != nil {
			return err
		}
		if _, _, found, err := findArcadeLedgerByIdem(r.Context(), tx, u.ID, idemKey); err != nil {
			return err
		} else if found {
			wallet = wObj
			history, err = loadArcadeHistory(r.Context(), tx, u.ID)
			return err
		}

		overdue, err := hasOverdueLoan(r.Context(), tx, u.ID, nowMS)
		if err != nil {
			return err
		}
		if overdue {
			errCode, errMsg = 403, "存在逾期未还借款，暂不可兑换辅助功能"
			return nil
		}
		if wObj.UnlockedPermanent[in.Feature] {
			errCode, errMsg = 409, "该辅助功能已永久解锁，无需兑换"
			return nil
		}
		if wObj.Balance < cost {
			errCode, errMsg = 400, fmt.Sprintf("云豆不足（需要 %d 云豆，当前 %d）", cost, wObj.Balance)
			return nil
		}

		wObj.Balance -= cost
		switch in.Plan {
		case "round":
			wObj.RoundFeatures[in.Feature]++
		case "day":
			base := nowMS
			if cur := wObj.TempFeatures[in.Feature]; cur > base {
				base = cur
			}
			wObj.TempFeatures[in.Feature] = base + arcadeDayMS
		case "week":
			base := nowMS
			if cur := wObj.TempFeatures[in.Feature]; cur > base {
				base = cur
			}
			wObj.TempFeatures[in.Feature] = base + 7*arcadeDayMS
		}

		if err := saveArcadeWallet(r.Context(), tx, u.ID, wObj, nowMS); err != nil {
			return err
		}
		meta := map[string]any{"feature": in.Feature, "plan": in.Plan}
		if matchKey != "" {
			meta["matchKey"] = matchKey
		}
		if err := appendArcadeLedger(r.Context(), tx, u.ID, idemKey, -cost, wObj.Balance, "helper_redeem", fmt.Sprintf("兑换%s（%s）", cfg.Label, planLabel), meta, nowMS); err != nil {
			return err
		}
		wallet = wObj
		history, err = loadArcadeHistory(r.Context(), tx, u.ID)
		return err
	})
	if err != nil {
		failErr(w, err)
		return
	}
	if errCode != 0 {
		fail(w, errCode, errMsg)
		return
	}
	writeJSON(w, 200, map[string]any{
		"ok":      true,
		"cost":    cost,
		"wallet":  wallet,
		"history": history,
	})
}

func (a *App) arcadeUndoHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		GameKey        string `json:"gameKey"`
		IdempotencyKey string `json:"idempotencyKey"`
	}
	if !arcadeDecodeBody(w, r, &in) {
		return
	}
	gameKey := strings.TrimSpace(in.GameKey)
	if gameKey != "" && !arcadeGameKeyRe.MatchString(gameKey) {
		fail(w, 400, "游戏标识无效")
		return
	}
	idemKey := arcadeCleanIdemKey(in.IdempotencyKey)
	now := a.now()
	nowMS := ms(now)

	var (
		errCode int
		errMsg  string
		wallet  *arcadeWallet
		history []arcadeLedgerItem
	)
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		wObj, _, err := ensureArcadeWalletTx(r.Context(), tx, u.ID, now)
		if err != nil {
			return err
		}
		if _, _, found, err := findArcadeLedgerByIdem(r.Context(), tx, u.ID, idemKey); err != nil {
			return err
		} else if found {
			wallet = wObj
			history, err = loadArcadeHistory(r.Context(), tx, u.ID)
			return err
		}

		overdue, err := hasOverdueLoan(r.Context(), tx, u.ID, nowMS)
		if err != nil {
			return err
		}
		if overdue {
			errCode, errMsg = 403, "存在逾期未还借款，暂不可购买悔棋"
			return nil
		}
		// Match economy.ts purchaseBoardUndo: require balance >= 25.
		if wObj.Balance < arcadeBoardUndoCost {
			errCode, errMsg = 400, fmt.Sprintf("云豆不足（需要 %d 云豆，当前 %d）", arcadeBoardUndoCost, wObj.Balance)
			return nil
		}
		wObj.Balance -= arcadeBoardUndoCost
		if err := saveArcadeWallet(r.Context(), tx, u.ID, wObj, nowMS); err != nil {
			return err
		}
		meta := map[string]any{}
		if gameKey != "" {
			meta["gameKey"] = gameKey
		}
		if err := appendArcadeLedger(r.Context(), tx, u.ID, idemKey, -arcadeBoardUndoCost, wObj.Balance, "undo", "购买棋类悔棋", meta, nowMS); err != nil {
			return err
		}
		wallet = wObj
		history, err = loadArcadeHistory(r.Context(), tx, u.ID)
		return err
	})
	if err != nil {
		failErr(w, err)
		return
	}
	if errCode != 0 {
		fail(w, errCode, errMsg)
		return
	}
	writeJSON(w, 200, map[string]any{
		"ok":      true,
		"cost":    arcadeBoardUndoCost,
		"wallet":  wallet,
		"history": history,
	})
}

func (a *App) arcadeLoansListHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	nowMS := ms(a.now())
	loans, err := a.loadArcadeLoans(r.Context(), a.collab.db, u.ID, nowMS)
	if err != nil {
		failErr(w, err)
		return
	}
	overdue, err := hasOverdueLoan(r.Context(), a.collab.db, u.ID, nowMS)
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{
		"loans":          loans,
		"hasOverdueLoan": overdue,
		"serverTime":     nowMS,
	})
}

func (a *App) arcadeDirectoryHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	dir, _, err := a.activeUserDirectory(r.Context(), a.collab.db)
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"users": dir})
}

func (a *App) arcadeLoanCreateHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		LenderUserID string `json:"lenderUserId"`
		Amount       int64  `json:"amount"`
		Note         string `json:"note"`
	}
	if !arcadeDecodeBody(w, r, &in) {
		return
	}
	lenderID := strings.TrimSpace(in.LenderUserID)
	if lenderID == "" || lenderID == u.ID {
		fail(w, 400, "请选择有效的出借对象")
		return
	}
	if in.Amount < 1 || in.Amount > arcadeMaxLoanAmount {
		fail(w, 400, fmt.Sprintf("借款金额必须在 1 到 %d 云豆之间", arcadeMaxLoanAmount))
		return
	}
	note := arcadeTrimRunes(in.Note, 200)
	now := a.now()
	nowMS := ms(now)
	loanID := newID()

	var (
		errCode int
		errMsg  string
		loan    *arcadeLoanView
		loans   []arcadeLoanView
		overdue bool
	)
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		_, dirByID, err := a.activeUserDirectory(r.Context(), tx)
		if err != nil {
			return err
		}
		if _, ok := dirByID[lenderID]; !ok {
			errCode, errMsg = 400, "出借账号不存在或已停用"
			return nil
		}
		wObj, _, err := ensureArcadeWalletTx(r.Context(), tx, u.ID, now)
		if err != nil {
			return err
		}
		if wObj.Balance >= 0 {
			errCode, errMsg = 400, "当前云豆余额未负债，无需发起借款"
			return nil
		}
		if _, err := tx.ExecContext(r.Context(), `
			INSERT INTO arcade_loans(
				id, borrower_user_id, lender_user_id, amount, principal_repaid, interest_rate,
				repay_mode, repay_days, repay_rounds, rounds_elapsed, due_at, status, note,
				created_at, updated_at, decided_at, settled_at
			) VALUES(?,?,?,?,0,0,'days',7,10,0,NULL,'pending',?,?,?,NULL,NULL)`,
			loanID, u.ID, lenderID, in.Amount, note, nowMS, nowMS); err != nil {
			return err
		}
		loan, err = a.loadArcadeLoanByID(r.Context(), tx, loanID, nowMS)
		if err != nil {
			return err
		}
		loans, err = a.loadArcadeLoans(r.Context(), tx, u.ID, nowMS)
		if err != nil {
			return err
		}
		overdue, err = hasOverdueLoan(r.Context(), tx, u.ID, nowMS)
		return err
	})
	if err != nil {
		failErr(w, err)
		return
	}
	if errCode != 0 {
		fail(w, errCode, errMsg)
		return
	}
	writeJSON(w, 200, map[string]any{
		"ok":             true,
		"loan":           loan,
		"loans":          loans,
		"hasOverdueLoan": overdue,
		"serverTime":     nowMS,
	})
}

func (a *App) arcadeLoanDecisionHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	loanID := strings.TrimSpace(r.PathValue("id"))
	var in struct {
		Decision     string `json:"decision"`
		Amount       *int64 `json:"amount"`
		RepayMode    string `json:"repayMode"`
		RepayDays    int64  `json:"repayDays"`
		RepayRounds  int64  `json:"repayRounds"`
		InterestRate *int64 `json:"interestRate"`
	}
	if !arcadeDecodeBody(w, r, &in) {
		return
	}
	if in.Decision != "approve" && in.Decision != "reject" {
		fail(w, 400, "审批决定无效")
		return
	}
	now := a.now()
	nowMS := ms(now)

	var (
		errCode int
		errMsg  string
		loan    *arcadeLoanView
		loans   []arcadeLoanView
		wallet  *arcadeWallet
		history []arcadeLedgerItem
		overdue bool
	)
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		cur, err := a.loadArcadeLoanByID(r.Context(), tx, loanID, nowMS)
		if errors.Is(err, sql.ErrNoRows) {
			errCode, errMsg = 404, "借款记录不存在"
			return nil
		}
		if err != nil {
			return err
		}
		if cur.LenderUserID != u.ID {
			errCode, errMsg = 403, "只有出借方可以审批该借款"
			return nil
		}
		if cur.Status != "pending" {
			errCode, errMsg = 409, "该借款已处理"
			return nil
		}

		lenderWallet, _, err := ensureArcadeWalletTx(r.Context(), tx, u.ID, now)
		if err != nil {
			return err
		}
		if in.Decision == "reject" {
			if _, err := tx.ExecContext(r.Context(), `
				UPDATE arcade_loans SET status = 'rejected', decided_at = ?, updated_at = ?
				WHERE id = ?`, nowMS, nowMS, loanID); err != nil {
				return err
			}
		} else {
			amount := cur.Amount
			if in.Amount != nil {
				if *in.Amount < 1 || *in.Amount > arcadeMaxLoanAmount {
					errCode, errMsg = 400, fmt.Sprintf("审批金额必须在 1 到 %d 云豆之间", arcadeMaxLoanAmount)
					return nil
				}
				amount = *in.Amount
			}
			repayMode := strings.TrimSpace(in.RepayMode)
			if repayMode == "" {
				repayMode = "days"
			}
			if repayMode != "days" && repayMode != "rounds" {
				errCode, errMsg = 400, "还款周期模式无效"
				return nil
			}
			repayDays := in.RepayDays
			if repayDays <= 0 {
				repayDays = 7
			}
			repayDays = clampInt64(repayDays, 1, 90)
			repayRounds := in.RepayRounds
			if repayRounds <= 0 {
				repayRounds = 10
			}
			repayRounds = clampInt64(repayRounds, 1, 200)
			interestRate := int64(0)
			if in.InterestRate != nil {
				if *in.InterestRate != 0 && *in.InterestRate != 5 && *in.InterestRate != 10 {
					errCode, errMsg = 400, "利率仅支持 0、5 或 10"
					return nil
				}
				interestRate = *in.InterestRate
			}
			if lenderWallet.Balance-amount < arcadeDebtLimit {
				errCode, errMsg = 400, "出借后云豆低于负债上限，无法放款"
				return nil
			}
			borrowerWallet, _, err := ensureArcadeWalletTx(r.Context(), tx, cur.BorrowerUserID, now)
			if err != nil {
				return err
			}
			lenderWallet.Balance -= amount
			borrowerWallet.Balance += amount
			if err := saveArcadeWallet(r.Context(), tx, u.ID, lenderWallet, nowMS); err != nil {
				return err
			}
			if err := saveArcadeWallet(r.Context(), tx, cur.BorrowerUserID, borrowerWallet, nowMS); err != nil {
				return err
			}
			meta := map[string]any{"loanId": loanID}
			if err := appendArcadeLedger(r.Context(), tx, u.ID, "", -amount, lenderWallet.Balance, "loan_disburse", "借出云豆给 "+cur.BorrowerName, meta, nowMS); err != nil {
				return err
			}
			if err := appendArcadeLedger(r.Context(), tx, cur.BorrowerUserID, "", amount, borrowerWallet.Balance, "loan_disburse", "收到好友借款："+cur.LenderName, meta, nowMS); err != nil {
				return err
			}
			var dueAt any
			if repayMode == "days" {
				dueAt = nowMS + repayDays*arcadeDayMS
			}
			if _, err := tx.ExecContext(r.Context(), `
				UPDATE arcade_loans
				SET amount = ?, interest_rate = ?, repay_mode = ?, repay_days = ?, repay_rounds = ?,
				    due_at = ?, status = 'active', decided_at = ?, updated_at = ?
				WHERE id = ?`,
				amount, interestRate, repayMode, repayDays, repayRounds, dueAt, nowMS, nowMS, loanID); err != nil {
				return err
			}
		}

		loan, err = a.loadArcadeLoanByID(r.Context(), tx, loanID, nowMS)
		if err != nil {
			return err
		}
		loans, err = a.loadArcadeLoans(r.Context(), tx, u.ID, nowMS)
		if err != nil {
			return err
		}
		wallet = lenderWallet
		history, err = loadArcadeHistory(r.Context(), tx, u.ID)
		if err != nil {
			return err
		}
		overdue, err = hasOverdueLoan(r.Context(), tx, u.ID, nowMS)
		return err
	})
	if err != nil {
		failErr(w, err)
		return
	}
	if errCode != 0 {
		fail(w, errCode, errMsg)
		return
	}
	writeJSON(w, 200, map[string]any{
		"ok":             true,
		"loan":           loan,
		"loans":          loans,
		"wallet":         wallet,
		"history":        history,
		"hasOverdueLoan": overdue,
		"serverTime":     nowMS,
	})
}

func (a *App) arcadeLoanRepayHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	loanID := strings.TrimSpace(r.PathValue("id"))
	var in struct {
		Amount int64 `json:"amount"`
	}
	if !arcadeDecodeBody(w, r, &in) {
		return
	}
	if in.Amount < 1 {
		fail(w, 400, "还款金额必须大于 0")
		return
	}
	now := a.now()
	nowMS := ms(now)

	var (
		errCode     int
		errMsg      string
		applied     int64
		remaining   int64
		onTime      bool
		unlockedAch []arcadeAchievementDef
		loan        *arcadeLoanView
		loans       []arcadeLoanView
		wallet      *arcadeWallet
		history     []arcadeLedgerItem
		overdue     bool
	)
	unlockedAch = []arcadeAchievementDef{}

	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		cur, err := a.loadArcadeLoanByID(r.Context(), tx, loanID, nowMS)
		if errors.Is(err, sql.ErrNoRows) {
			errCode, errMsg = 404, "借款记录不存在"
			return nil
		}
		if err != nil {
			return err
		}
		if cur.BorrowerUserID != u.ID {
			errCode, errMsg = 403, "只有借款方可以归还该借款"
			return nil
		}
		if cur.Status != "active" {
			errCode, errMsg = 409, "该借款当前不可还款"
			return nil
		}
		totalDue := arcadeLoanTotalDue(cur.Amount, cur.InterestRate)
		rem := totalDue - cur.PrincipalRepaid
		if rem <= 0 {
			errCode, errMsg = 409, "该借款已结清"
			return nil
		}
		applied = in.Amount
		if applied > rem {
			applied = rem
		}

		borrowerWallet, _, err := ensureArcadeWalletTx(r.Context(), tx, u.ID, now)
		if err != nil {
			return err
		}
		if borrowerWallet.Balance-applied < arcadeDebtLimit {
			errCode, errMsg = 400, "还款后云豆将低于负债上限，请减少还款金额"
			return nil
		}
		lenderWallet, _, err := ensureArcadeWalletTx(r.Context(), tx, cur.LenderUserID, now)
		if err != nil {
			return err
		}

		borrowerWallet.Balance -= applied
		lenderWallet.Balance += applied
		newRepaid := cur.PrincipalRepaid + applied
		remaining = totalDue - newRepaid
		fullyRepaid := remaining <= 0

		if cur.RepayMode == "days" {
			onTime = cur.DueAt != nil && nowMS <= *cur.DueAt
		} else {
			onTime = cur.RoundsElapsed <= cur.RepayRounds
		}

		bLabel := "归还借款给 " + cur.LenderName
		if fullyRepaid && onTime {
			bLabel = "按时归还借款：" + cur.LenderName
		}
		meta := map[string]any{"loanId": loanID, "onTime": onTime}
		if err := appendArcadeLedger(r.Context(), tx, u.ID, "", -applied, borrowerWallet.Balance, "loan_repay", bLabel, meta, nowMS); err != nil {
			return err
		}
		if err := appendArcadeLedger(r.Context(), tx, cur.LenderUserID, "", applied, lenderWallet.Balance, "loan_repay", "收到借款归还："+cur.BorrowerName, meta, nowMS); err != nil {
			return err
		}

		if fullyRepaid {
			if onTime {
				borrowerWallet.RepaidOnTimeCount++
				unlockedAch, err = evaluateArcadeAchievementsTx(r.Context(), tx, u.ID, borrowerWallet, nowMS)
				if err != nil {
					return err
				}
			}
			if _, err := tx.ExecContext(r.Context(), `
				UPDATE arcade_loans
				SET principal_repaid = ?, status = 'repaid', settled_at = ?, updated_at = ?
				WHERE id = ?`, newRepaid, nowMS, nowMS, loanID); err != nil {
				return err
			}
		} else {
			if _, err := tx.ExecContext(r.Context(), `
				UPDATE arcade_loans
				SET principal_repaid = ?, updated_at = ?
				WHERE id = ?`, newRepaid, nowMS, loanID); err != nil {
				return err
			}
		}
		if err := saveArcadeWallet(r.Context(), tx, u.ID, borrowerWallet, nowMS); err != nil {
			return err
		}
		if err := saveArcadeWallet(r.Context(), tx, cur.LenderUserID, lenderWallet, nowMS); err != nil {
			return err
		}

		loan, err = a.loadArcadeLoanByID(r.Context(), tx, loanID, nowMS)
		if err != nil {
			return err
		}
		loans, err = a.loadArcadeLoans(r.Context(), tx, u.ID, nowMS)
		if err != nil {
			return err
		}
		wallet = borrowerWallet
		history, err = loadArcadeHistory(r.Context(), tx, u.ID)
		if err != nil {
			return err
		}
		overdue, err = hasOverdueLoan(r.Context(), tx, u.ID, nowMS)
		return err
	})
	if err != nil {
		failErr(w, err)
		return
	}
	if errCode != 0 {
		fail(w, errCode, errMsg)
		return
	}
	writeJSON(w, 200, map[string]any{
		"ok":                   true,
		"applied":              applied,
		"remaining":            remaining,
		"onTime":               onTime,
		"unlockedAchievements": unlockedAch,
		"loan":                 loan,
		"loans":                loans,
		"wallet":               wallet,
		"history":              history,
		"hasOverdueLoan":       overdue,
		"serverTime":           nowMS,
	})
}

func (a *App) arcadeLoanExtendHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	loanID := strings.TrimSpace(r.PathValue("id"))
	var in struct {
		ExtraDays   int64 `json:"extraDays"`
		ExtraRounds int64 `json:"extraRounds"`
	}
	if !arcadeDecodeBody(w, r, &in) {
		return
	}
	nowMS := ms(a.now())

	var (
		errCode int
		errMsg  string
		loan    *arcadeLoanView
		loans   []arcadeLoanView
		overdue bool
	)
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		cur, err := a.loadArcadeLoanByID(r.Context(), tx, loanID, nowMS)
		if errors.Is(err, sql.ErrNoRows) {
			errCode, errMsg = 404, "借款记录不存在"
			return nil
		}
		if err != nil {
			return err
		}
		if cur.LenderUserID != u.ID {
			errCode, errMsg = 403, "只有出借方可以展期该借款"
			return nil
		}
		if cur.Status != "active" {
			errCode, errMsg = 409, "该借款当前不可展期"
			return nil
		}
		if cur.RepayMode == "days" {
			extra := in.ExtraDays
			if extra <= 0 {
				extra = 7
			}
			extra = clampInt64(extra, 1, 90)
			base := nowMS
			if cur.DueAt != nil && *cur.DueAt > base {
				base = *cur.DueAt
			}
			newDue := base + extra*arcadeDayMS
			if _, err := tx.ExecContext(r.Context(), `
				UPDATE arcade_loans SET repay_days = repay_days + ?, due_at = ?, updated_at = ?
				WHERE id = ?`, extra, newDue, nowMS, loanID); err != nil {
				return err
			}
		} else {
			extra := in.ExtraRounds
			if extra <= 0 {
				extra = 10
			}
			extra = clampInt64(extra, 1, 200)
			if _, err := tx.ExecContext(r.Context(), `
				UPDATE arcade_loans SET repay_rounds = repay_rounds + ?, updated_at = ?
				WHERE id = ?`, extra, nowMS, loanID); err != nil {
				return err
			}
		}
		loan, err = a.loadArcadeLoanByID(r.Context(), tx, loanID, nowMS)
		if err != nil {
			return err
		}
		loans, err = a.loadArcadeLoans(r.Context(), tx, u.ID, nowMS)
		if err != nil {
			return err
		}
		overdue, err = hasOverdueLoan(r.Context(), tx, u.ID, nowMS)
		return err
	})
	if err != nil {
		failErr(w, err)
		return
	}
	if errCode != 0 {
		fail(w, errCode, errMsg)
		return
	}
	writeJSON(w, 200, map[string]any{
		"ok":             true,
		"loan":           loan,
		"loans":          loans,
		"hasOverdueLoan": overdue,
		"serverTime":     nowMS,
	})
}

func (a *App) arcadeLoanForgiveHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	loanID := strings.TrimSpace(r.PathValue("id"))
	nowMS := ms(a.now())

	var (
		errCode int
		errMsg  string
		loan    *arcadeLoanView
		loans   []arcadeLoanView
		overdue bool
	)
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		cur, err := a.loadArcadeLoanByID(r.Context(), tx, loanID, nowMS)
		if errors.Is(err, sql.ErrNoRows) {
			errCode, errMsg = 404, "借款记录不存在"
			return nil
		}
		if err != nil {
			return err
		}
		if cur.LenderUserID != u.ID {
			errCode, errMsg = 403, "只有出借方可以豁免该借款"
			return nil
		}
		if cur.Status != "active" {
			errCode, errMsg = 409, "该借款当前不可豁免"
			return nil
		}
		if _, err := tx.ExecContext(r.Context(), `
			UPDATE arcade_loans SET status = 'forgiven', settled_at = ?, updated_at = ?
			WHERE id = ?`, nowMS, nowMS, loanID); err != nil {
			return err
		}
		loan, err = a.loadArcadeLoanByID(r.Context(), tx, loanID, nowMS)
		if err != nil {
			return err
		}
		loans, err = a.loadArcadeLoans(r.Context(), tx, u.ID, nowMS)
		if err != nil {
			return err
		}
		overdue, err = hasOverdueLoan(r.Context(), tx, u.ID, nowMS)
		return err
	})
	if err != nil {
		failErr(w, err)
		return
	}
	if errCode != 0 {
		fail(w, errCode, errMsg)
		return
	}
	writeJSON(w, 200, map[string]any{
		"ok":             true,
		"loan":           loan,
		"loans":          loans,
		"hasOverdueLoan": overdue,
		"serverTime":     nowMS,
	})
}

func (a *App) arcadeLeaderboardHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	game := strings.TrimSpace(r.URL.Query().Get("game"))
	if game == "" {
		game = "all"
	}
	if game != "all" && !arcadeGameKeyRe.MatchString(game) {
		fail(w, 400, "游戏筛选参数无效")
		return
	}
	metric := strings.TrimSpace(r.URL.Query().Get("metric"))
	if metric == "" {
		metric = "balance"
	}
	switch metric {
	case "balance", "wins", "winRate", "bestScore":
	default:
		fail(w, 400, "排序指标无效")
		return
	}
	limit := 50
	if rawLimit := strings.TrimSpace(r.URL.Query().Get("limit")); rawLimit != "" {
		parsed, err := strconv.Atoi(rawLimit)
		if err != nil || parsed < 1 {
			fail(w, 400, "limit 参数无效")
			return
		}
		if parsed > 200 {
			parsed = 200
		}
		limit = parsed
	}

	ctx := r.Context()
	dir, _, err := a.activeUserDirectory(ctx, a.collab.db)
	if err != nil {
		failErr(w, err)
		return
	}

	balances := map[string]int64{}
	wRows, err := a.collab.db.QueryContext(ctx, `SELECT user_id, balance FROM arcade_wallets`)
	if err != nil {
		failErr(w, err)
		return
	}
	for wRows.Next() {
		var uid string
		var bal int64
		if err := wRows.Scan(&uid, &bal); err != nil {
			wRows.Close()
			failErr(w, err)
			return
		}
		balances[uid] = bal
	}
	if err := wRows.Err(); err != nil {
		wRows.Close()
		failErr(w, err)
		return
	}
	wRows.Close()

	statsByUser := map[string]arcadeGameStat{}
	var sRows *sql.Rows
	if game == "all" {
		sRows, err = a.collab.db.QueryContext(ctx, `
			SELECT user_id, SUM(wins), SUM(losses), SUM(draws), MAX(best_score), MAX(last_played_at)
			FROM arcade_stats
			GROUP BY user_id`)
	} else {
		sRows, err = a.collab.db.QueryContext(ctx, `
			SELECT user_id, wins, losses, draws, best_score, last_played_at
			FROM arcade_stats
			WHERE game_key = ?`, game)
	}
	if err != nil {
		failErr(w, err)
		return
	}
	for sRows.Next() {
		var uid string
		var st arcadeGameStat
		if err := sRows.Scan(&uid, &st.Wins, &st.Losses, &st.Draws, &st.BestScore, &st.LastPlayedAt); err != nil {
			sRows.Close()
			failErr(w, err)
			return
		}
		statsByUser[uid] = st
	}
	if err := sRows.Err(); err != nil {
		sRows.Close()
		failErr(w, err)
		return
	}
	sRows.Close()

	entries := make([]arcadeLeaderboardEntry, 0, len(dir))
	for _, pub := range dir {
		bal, hasWallet := balances[pub.ID]
		st := statsByUser[pub.ID]
		gamesPlayed := st.Wins + st.Losses + st.Draws
		winRate := 0.0
		if gamesPlayed > 0 {
			winRate = math.Round(float64(st.Wins)*10000/float64(gamesPlayed)) / 100
		}
		entries = append(entries, arcadeLeaderboardEntry{
			UserID:       pub.ID,
			Username:     pub.Username,
			DisplayName:  pub.DisplayName,
			Avatar:       pub.Avatar,
			IsSelf:       pub.ID == u.ID,
			HasWallet:    hasWallet,
			Balance:      bal,
			Wins:         st.Wins,
			Losses:       st.Losses,
			Draws:        st.Draws,
			GamesPlayed:  gamesPlayed,
			WinRate:      winRate,
			BestScore:    st.BestScore,
			LastPlayedAt: st.LastPlayedAt,
		})
	}

	sort.Slice(entries, func(i, j int) bool {
		aItem, bItem := entries[i], entries[j]
		switch metric {
		case "wins":
			if aItem.Wins != bItem.Wins {
				return aItem.Wins > bItem.Wins
			}
		case "winRate":
			if aItem.WinRate != bItem.WinRate {
				return aItem.WinRate > bItem.WinRate
			}
		case "bestScore":
			if aItem.BestScore != bItem.BestScore {
				return aItem.BestScore > bItem.BestScore
			}
		default:
			if aItem.Balance != bItem.Balance {
				return aItem.Balance > bItem.Balance
			}
		}
		if aItem.Wins != bItem.Wins {
			return aItem.Wins > bItem.Wins
		}
		if aItem.Balance != bItem.Balance {
			return aItem.Balance > bItem.Balance
		}
		return aItem.Username < bItem.Username
	})

	total := len(entries)
	if len(entries) > limit {
		entries = entries[:limit]
	}
	for i := range entries {
		entries[i].Rank = i + 1
	}

	writeJSON(w, 200, map[string]any{
		"game":       game,
		"metric":     metric,
		"entries":    entries,
		"total":      total,
		"serverTime": ms(a.now()),
	})
}
