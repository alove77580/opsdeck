// 作者：Lethe；创建日期：2026-12-19。
// 自助中继积分规则、账本、兑换与永久权益管理。
package app

import (
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type PointsConfig struct {
	Enabled           bool  `json:"enabled"`           // 是否奖励有效在线时长
	IntervalSeconds   int64 `json:"intervalSeconds"`   // 每个结算周期秒数
	PointsPerInterval int64 `json:"pointsPerInterval"` // 每周期基础积分
	PremiumMultiplier int64 `json:"premiumMultiplier"` // 优质节点奖励倍率
	DailyCapPerNode   int64 `json:"dailyCapPerNode"`   // 单节点每日积分上限
	MaxRelaysPerUser  int   `json:"maxRelaysPerUser"`  // 每用户最多可登记节点数
}

type PointsRedeemItem struct {
	ID           string `json:"id"`           // 商品唯一标识
	Name         string `json:"name"`         // 商品中文名称
	Cost         int64  `json:"cost"`         // 单件所需积分
	RewardType   string `json:"rewardType"`   // 奖励类型
	RewardAmount int    `json:"rewardAmount"` // 单件奖励数量或天数
	Enabled      bool   `json:"enabled"`      // 是否开放兑换
}

type PointsLedgerEntry struct {
	ID      string    `json:"id"`               // 流水唯一编号
	UserID  string    `json:"userId"`           // 积分归属用户
	Delta   int64     `json:"delta"`            // 积分变动，支出为负
	Balance int64     `json:"balance"`          // 变动后余额
	Reason  string    `json:"reason"`           // 中继在线、兑换或管理员调整
	Note    string    `json:"note,omitempty"`   // 中文说明
	NodeID  string    `json:"nodeId,omitempty"` // 奖励节点编号
	ItemID  string    `json:"itemId,omitempty"` // 兑换商品编号
	At      time.Time `json:"at"`               // 流水发生时间
}

// pointsTransaction 保存尚未提交事务的原值，重启时撤回未完成的积分变更。
type pointsTransaction struct {
	UserID             string            `json:"userId"`
	BeforeSubscription *UserSubscription `json:"beforeSubscription,omitempty"`
	BeforeRelay        *relayNode        `json:"beforeRelay,omitempty"`
	BeforeDisabled     *bool             `json:"beforeDisabled,omitempty"`
	LedgerSize         int               `json:"ledgerSize"`
}

type pointsStoreFile struct {
	Pending *pointsTransaction `json:"pending,omitempty"`

	Config PointsConfig        `json:"config"`
	Items  []PointsRedeemItem  `json:"items"`
	Ledger []PointsLedgerEntry `json:"ledger"`
}

type pointsState struct {
	mu sync.Mutex
	pointsStoreFile
	loadErr error
}

func defaultPointsConfig() PointsConfig { return PointsConfig{true, 3600, 1, 2, 48, 5} }
func defaultPointsItems() []PointsRedeemItem {
	return []PointsRedeemItem{
		{"server_1", "+1 台服务器（永久）", 100, "bonus_servers", 1, true},
		{"device_1", "+1 台在线设备（永久）", 100, "bonus_devices", 1, true},
		{"premium_relay_7d", "优质中继自动连接 7 天", 50, "premium_relay_days", 7, true},
		{"premium_relay_30d", "优质中继自动连接 30 天", 180, "premium_relay_days", 30, true},
	}
}

// pointsState 只在首次使用时读取，损坏的数据文件禁止覆盖。
func (a *App) pointsState() *pointsState {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.points != nil {
		return a.points
	}
	s := &pointsState{pointsStoreFile: pointsStoreFile{Config: defaultPointsConfig(), Items: defaultPointsItems(), Ledger: []PointsLedgerEntry{}}}
	if a.store != nil {
		raw, err := os.ReadFile(filepath.Join(a.store.dir, "points-store.json"))
		if err == nil {
			if json.Unmarshal(raw, &s.pointsStoreFile) != nil || validatePointsConfig(s.Config, s.Items) != nil {
				s.loadErr = errors.New("积分数据文件无效，请联系管理员恢复")
			}
		} else if !os.IsNotExist(err) {
			s.loadErr = errors.New("读取积分数据失败")
		}
	}
	a.points = s
	return s
}

func validatePointsConfig(c PointsConfig, items []PointsRedeemItem) error {
	if c.IntervalSeconds < 1 || c.IntervalSeconds > 86400*30 || c.PointsPerInterval < 1 || c.PointsPerInterval > 1000000 || c.PremiumMultiplier < 1 || c.PremiumMultiplier > 100 || c.DailyCapPerNode < 1 || c.DailyCapPerNode > 1000000000 || c.MaxRelaysPerUser < 1 || c.MaxRelaysPerUser > 100 {
		return errors.New("积分规则超出允许范围")
	}
	if len(items) > 100 {
		return errors.New("兑换商品最多 100 项")
	}
	seen := map[string]bool{}
	for _, it := range items {
		if it.ID == "" || len(it.ID) > 64 || seen[it.ID] || strings.TrimSpace(it.Name) == "" || len([]rune(it.Name)) > 100 || it.Cost < 1 || it.Cost > 1000000000 || it.RewardAmount < 1 || it.RewardAmount > 10000 {
			return errors.New("兑换商品配置无效或标识重复")
		}
		if it.RewardType != "bonus_servers" && it.RewardType != "bonus_devices" && it.RewardType != "premium_relay_days" {
			return errors.New("兑换奖励类型无效")
		}
		seen[it.ID] = true
	}
	return nil
}
func (a *App) persistPointsLocked(s *pointsState) error {
	if s.loadErr != nil {
		return s.loadErr
	}
	if a.store == nil {
		return nil
	}
	return writeDistributionJSON(filepath.Join(a.store.dir, "points-store.json"), s.pointsStoreFile)
}

// savePointsSubscriptionLocked 调用方按节点、积分、订阅顺序持锁；先记录撤回信息，再写各文件。
func (a *App) savePointsSubscriptionLocked(s *pointsState, sub UserSubscription, entry *PointsLedgerEntry, details ...pointsTransaction) error {
	if s.loadErr != nil {
		return s.loadErr
	}
	if a.store.state.Subscriptions == nil {
		a.store.state.Subscriptions = map[string]UserSubscription{}
	}
	old, existed := a.store.state.Subscriptions[sub.UserID]
	tx := &pointsTransaction{UserID: sub.UserID, LedgerSize: len(s.Ledger)}
	if existed {
		tx.BeforeSubscription = &old
	}
	if len(details) > 0 {
		if details[0].BeforeRelay != nil {
			copyNode := *details[0].BeforeRelay
			tx.BeforeRelay = &copyNode
		}
		tx.BeforeDisabled = details[0].BeforeDisabled
	}
	s.Pending = tx
	if entry != nil {
		entry.ID = newID()
		entry.UserID = sub.UserID
		entry.Balance = sub.PointsBalance
		s.Ledger = append(s.Ledger, *entry)
	}
	if err := a.persistPointsLocked(s); err != nil {
		s.Ledger = s.Ledger[:tx.LedgerSize]
		s.Pending = nil
		return err
	}
	a.store.state.Subscriptions[sub.UserID] = baseSubscription(sub)
	err := a.store.saveLocked()
	if err == nil && tx.BeforeRelay != nil {
		err = a.persistRelaysLocked(a.relay)
	}
	if err == nil {
		s.Pending = nil
		err = a.persistPointsLocked(s)
	}
	if err == nil {
		return nil
	}
	// 原值已随账本先落盘；撤回失败时保留事务，禁止继续写入并由下次启动恢复。
	s.Pending = tx
	if rollbackErr := a.rollbackPointsTransactionLocked(s); rollbackErr != nil {
		s.loadErr = errors.New("积分事务恢复失败，请重启并检查数据目录")
	}
	return err
}

func (a *App) rollbackPointsTransactionLocked(s *pointsState) error {
	tx := s.Pending
	if tx == nil {
		return nil
	}
	if tx.UserID == "" || tx.LedgerSize < 0 || tx.LedgerSize > len(s.Ledger) {
		return errors.New("积分事务记录无效")
	}
	if a.store.state.Subscriptions == nil {
		a.store.state.Subscriptions = map[string]UserSubscription{}
	}
	if tx.BeforeSubscription != nil {
		a.store.state.Subscriptions[tx.UserID] = *tx.BeforeSubscription
	} else {
		delete(a.store.state.Subscriptions, tx.UserID)
	}
	if tx.BeforeDisabled != nil {
		for i := range a.store.state.Users {
			if a.store.state.Users[i].ID == tx.UserID {
				a.store.state.Users[i].Disabled = *tx.BeforeDisabled
				break
			}
		}
	}
	if tx.BeforeRelay != nil {
		if node, ok := a.relay.nodes[tx.BeforeRelay.ID]; ok {
			*node = *tx.BeforeRelay
		} else {
			copyNode := *tx.BeforeRelay
			a.relay.nodes[copyNode.ID] = &copyNode
		}
	}
	s.Ledger = s.Ledger[:tx.LedgerSize]
	if err := a.store.saveLocked(); err != nil {
		return err
	}
	if tx.BeforeRelay != nil {
		if err := a.persistRelaysLocked(a.relay); err != nil {
			return err
		}
	}
	s.Pending = nil
	if err := a.persistPointsLocked(s); err != nil {
		s.Pending = tx
		return err
	}
	return nil
}

// recoverPointsTransaction 在开放请求前撤回因进程中断未完成的余额、账本与节点结算。
func (a *App) recoverPointsTransaction() error {
	s := a.pointsState()
	if s.loadErr != nil {
		return s.loadErr
	}
	if s.Pending == nil {
		return nil
	}
	rs := a.relayState()
	rs.mu.Lock()
	defer rs.mu.Unlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	if err := a.rollbackPointsTransactionLocked(s); err != nil {
		return errors.New("恢复积分事务失败，请检查数据目录")
	}
	return nil
}

func extendPremiumRelay(sub *UserSubscription, days int, now time.Time) {
	base := now
	if sub.PremiumRelayExpiresAt != nil && sub.PremiumRelayExpiresAt.After(base) {
		base = *sub.PremiumRelayExpiresAt
	}
	exp := base.AddDate(0, 0, days)
	sub.PremiumRelayExpiresAt = &exp
}

func (a *App) accountPointsHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	s := a.pointsState()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.loadErr != nil {
		fail(w, 500, s.loadErr.Error())
		return
	}
	a.store.mu.RLock()
	sub := a.effectiveSubscriptionLocked(u, a.now())
	a.store.mu.RUnlock()
	ledger := []PointsLedgerEntry{}
	var earned, spent int64
	for i := len(s.Ledger) - 1; i >= 0; i-- {
		e := s.Ledger[i]
		if e.UserID != u.ID {
			continue
		}
		if e.Delta > 0 {
			earned += e.Delta
		} else {
			spent -= e.Delta
		}
		if len(ledger) < 100 {
			ledger = append(ledger, e)
		}
	}
	items := []PointsRedeemItem{}
	for _, it := range s.Items {
		if it.Enabled {
			items = append(items, it)
		}
	}
	writeJSON(w, 200, map[string]any{"balance": sub.PointsBalance, "totalEarned": earned, "totalSpent": spent, "premiumRelayExpiresAt": sub.PremiumRelayExpiresAt, "bonusServers": sub.BonusServers, "bonusDevices": sub.BonusDevices, "ledger": ledger, "config": s.Config, "items": items})
}

func (a *App) accountPointsRedeemHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		ItemID   string `json:"itemId"`
		Quantity int    `json:"quantity"`
	}
	if !decode(w, r, &in) {
		return
	}
	if in.Quantity < 1 || in.Quantity > 100 {
		fail(w, 400, "兑换数量需在 1-100 之间")
		return
	}
	s := a.pointsState()
	s.mu.Lock()
	defer s.mu.Unlock()
	var item PointsRedeemItem
	for _, it := range s.Items {
		if it.ID == in.ItemID && it.Enabled {
			item = it
			break
		}
	}
	if item.ID == "" {
		fail(w, 400, "兑换商品不存在或已停用")
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	sub := baseSubscription(a.effectiveSubscriptionLocked(u, a.now()))
	cost := item.Cost * int64(in.Quantity)
	if sub.PointsBalance < cost {
		fail(w, 400, "积分余额不足")
		return
	}
	amount := item.RewardAmount * in.Quantity
	switch item.RewardType {
	case "bonus_servers":
		if sub.BonusServers > math.MaxInt-amount {
			fail(w, 400, "服务器配额超出范围")
			return
		}
		sub.BonusServers += amount
	case "bonus_devices":
		if sub.BonusDevices > math.MaxInt-amount {
			fail(w, 400, "设备配额超出范围")
			return
		}
		sub.BonusDevices += amount
	case "premium_relay_days":
		extendPremiumRelay(&sub, amount, a.now())
	default:
		fail(w, 400, "兑换奖励类型无效")
		return
	}
	sub.PointsBalance -= cost
	sub.UpdatedAt = a.now()
	e := PointsLedgerEntry{Delta: -cost, Reason: "redeem", ItemID: item.ID, Note: item.Name, At: a.now()}
	if err := a.savePointsSubscriptionLocked(s, sub, &e); err != nil {
		fail(w, 500, "兑换保存失败，积分未扣减")
		return
	}
	applyBonusQuota(&sub)
	writeJSON(w, 200, map[string]any{"ok": true, "balance": sub.PointsBalance, "subscription": sub})
}

func (a *App) adminPointsConfigHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	s := a.pointsState()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.loadErr != nil {
		fail(w, 500, s.loadErr.Error())
		return
	}
	if r.Method == http.MethodPost {
		var in struct {
			Config *PointsConfig       `json:"config"`
			Items  *[]PointsRedeemItem `json:"items"`
		}
		if !decode(w, r, &in) {
			return
		}
		c, items := s.Config, s.Items
		if in.Config != nil {
			c = *in.Config
		}
		if in.Items != nil {
			items = *in.Items
		}
		if err := validatePointsConfig(c, items); err != nil {
			fail(w, 400, err.Error())
			return
		}
		old := s.pointsStoreFile
		s.Config = c
		s.Items = items
		if err := a.persistPointsLocked(s); err != nil {
			s.pointsStoreFile = old
			fail(w, 500, "保存积分规则失败")
			return
		}
	}
	writeJSON(w, 200, map[string]any{"config": s.Config, "items": s.Items})
}

// creditRelayUptimeLocked 调用方持有节点锁；锁顺序固定为节点、积分、订阅。
func (a *App) creditRelayUptimeLocked(node *relayNode, now time.Time) error {
	s := a.pointsState()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.loadErr != nil {
		return s.loadErr
	}
	if !s.Config.Enabled || !node.Enabled || node.OwnerUserID == "" || !isValidPublicRelayHost(node.Host) || node.Port < 1024 || node.Port > 65535 {
		node.LastValidTickAt = time.Time{}
		return nil
	}
	old := *node
	if !node.LastValidTickAt.IsZero() {
		delta := now.Sub(node.LastValidTickAt)
		if delta > 0 && delta <= 120*time.Second {
			seconds := int64(delta / time.Second)
			node.OnlineSeconds += seconds
			node.PendingRewardSeconds += seconds
		}
	}
	if !node.LastValidTickAt.IsZero() && !now.After(node.LastValidTickAt) {
		return nil
	}
	node.LastValidTickAt = now
	date := now.UTC().Format("2006-01-02")
	if node.DailyCreditedDate != date {
		node.DailyCreditedDate = date
		node.DailyCreditedPoints = 0
	}
	periods := node.PendingRewardSeconds / s.Config.IntervalSeconds
	if periods == 0 {
		return nil
	}
	// 已超过每日上限的完整周期仍消耗，避免跨天补领。
	node.PendingRewardSeconds %= s.Config.IntervalSeconds
	reward := periods * s.Config.PointsPerInterval
	if node.IsPremium {
		reward *= s.Config.PremiumMultiplier
	}
	remaining := s.Config.DailyCapPerNode - node.DailyCreditedPoints
	if reward > remaining {
		reward = remaining
	}
	if reward <= 0 {
		return nil
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	var owner User
	for _, u := range a.store.state.Users {
		if u.ID == node.OwnerUserID {
			owner = u
			break
		}
	}
	if owner.ID == "" || owner.Disabled {
		node.LastValidTickAt = time.Time{}
		return nil
	}
	sub := baseSubscription(a.effectiveSubscriptionLocked(owner, now))
	if sub.PointsBalance > math.MaxInt64-reward {
		*node = old
		return errors.New("积分余额超出范围")
	}
	sub.PointsBalance += reward
	sub.UpdatedAt = now
	entry := PointsLedgerEntry{Delta: reward, Reason: "relay_uptime", NodeID: node.ID, Note: "中继有效在线时长奖励", At: now}
	node.TotalPointsEarned += reward
	node.DailyCreditedPoints += reward
	node.LastCreditedAt = now
	if err := a.savePointsSubscriptionLocked(s, sub, &entry, pointsTransaction{BeforeRelay: &old}); err != nil {
		*node = old
		return err
	}
	return nil
}

// pointsUserAdjustment 为后台用户编辑提供可选的永久配额与积分字段。
type pointsUserAdjustment struct {
	BonusServers          *int    `json:"bonusServers"`
	BonusDevices          *int    `json:"bonusDevices"`
	AddServers            *int    `json:"addServers"`
	AddDevices            *int    `json:"addDevices"`
	PremiumRelayExpiresAt *string `json:"premiumRelayExpiresAt"`
	AddPremiumRelayDays   *int    `json:"addPremiumRelayDays"`
	PointsDelta           *int64  `json:"pointsDelta"`
	PointsNote            *string `json:"pointsNote"`
}

func applyAdminPointsAdjustment(sub *UserSubscription, in pointsUserAdjustment, now time.Time) (*PointsLedgerEntry, error) {
	pairs := []struct {
		value *int
		set   *int
		add   *int
	}{{&sub.BonusServers, in.BonusServers, in.AddServers}, {&sub.BonusDevices, in.BonusDevices, in.AddDevices}}
	for _, p := range pairs {
		if p.set != nil {
			if *p.set < 0 || *p.set > 1000000 {
				return nil, errors.New("额外配额需在 0-1000000 之间")
			}
			*p.value = *p.set
		}
		if p.add != nil {
			if *p.add < -1000000 || *p.add > 1000000 {
				return nil, errors.New("额外配额调整超出范围")
			}
			*p.value += *p.add
		}
		if *p.value < 0 || *p.value > 1000000 {
			return nil, errors.New("调整后的额外配额需在 0-1000000 之间")
		}
	}
	if in.PremiumRelayExpiresAt != nil {
		raw := strings.TrimSpace(*in.PremiumRelayExpiresAt)
		if raw == "" {
			sub.PremiumRelayExpiresAt = nil
		} else {
			exp, err := parseFlexibleTime(raw)
			if err != nil {
				return nil, errors.New("优质中继到期时间格式无效，请使用 RFC3339 或 YYYY-MM-DD")
			}
			sub.PremiumRelayExpiresAt = &exp
		}
	}
	if in.AddPremiumRelayDays != nil {
		if *in.AddPremiumRelayDays < -36500 || *in.AddPremiumRelayDays > 36500 {
			return nil, errors.New("优质中继天数调整超出范围")
		}
		extendPremiumRelay(sub, *in.AddPremiumRelayDays, now)
	}
	note := "管理员调整积分"
	if in.PointsNote != nil {
		note = strings.TrimSpace(*in.PointsNote)
		if len([]rune(note)) > 200 {
			return nil, errors.New("积分备注不能超过 200 个字符")
		}
	}
	if in.PointsDelta != nil && *in.PointsDelta != 0 {
		delta := *in.PointsDelta
		if delta == math.MinInt64 || (delta < 0 && sub.PointsBalance < -delta) || (delta > 0 && sub.PointsBalance > math.MaxInt64-delta) {
			return nil, errors.New("积分调整后余额不能为负或超出范围")
		}
		sub.PointsBalance += delta
		return &PointsLedgerEntry{Delta: delta, Reason: "admin_adjust", Note: note, At: now}, nil
	}
	return nil, nil
}
