// 作者：Lethe；创建日期：2026-12-18。
// 官方多中继池控制面：节点登记、心跳探活、90% 流量上限自动排空与公开节点发现。
package app

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	relayHeartbeatTTL   = 90 * time.Second
	relayDrainThreshold = 0.90
	relayDefaultPort    = 18443
	relayDefaultHost    = "opsdeck.itzkb.cn"
)

// relayNode 表示控制面持久化保存的单个官方中继节点配置与运行态。
type relayNode struct {
	OwnerUserID          string    `json:"ownerUserId,omitempty"`          // 空值表示官方节点，否则为节点归属用户
	OwnerName            string    `json:"ownerName,omitempty"`            // 归属用户的显示名称快照
	IsPremium            bool      `json:"isPremium,omitempty"`            // 仅官方管理员可标记的优质节点
	OnlineSeconds        int64     `json:"onlineSeconds,omitempty"`        // 累计有效在线秒数
	PendingRewardSeconds int64     `json:"pendingRewardSeconds,omitempty"` // 尚未结算的有效在线秒数
	LastValidTickAt      time.Time `json:"lastValidTickAt,omitempty"`      // 最近一次有效计时心跳
	LastCreditedAt       time.Time `json:"lastCreditedAt,omitempty"`       // 最近一次成功发放积分时间
	DailyCreditedDate    string    `json:"dailyCreditedDate,omitempty"`    // 当前每日积分周期，按 UTC 日期
	DailyCreditedPoints  int64     `json:"dailyCreditedPoints,omitempty"`  // 当前 UTC 日期已发放积分
	TotalPointsEarned    int64     `json:"totalPointsEarned,omitempty"`    // 节点累计获得积分

	ID              string    `json:"id"`
	Name            string    `json:"name"`
	Host            string    `json:"host"`
	Port            int       `json:"port"`
	Enabled         bool      `json:"enabled"`
	MonthlyQuotaGB  int64     `json:"monthlyQuotaGb"` // 0 表示不限流量
	ResetDay        int       `json:"resetDay"`       // 每月流量重置日（1-28）
	Note            string    `json:"note,omitempty"`
	TokenHash       string    `json:"tokenHash"` // 仅存 SHA-256 摘要，不落盘明文
	Draining        bool      `json:"draining"`
	UsedBytes       int64     `json:"usedBytes"`
	PeriodKey       string    `json:"periodKey,omitempty"`
	ActiveConns     int       `json:"activeConns"`
	Version         string    `json:"version,omitempty"`
	LastHeartbeatAt time.Time `json:"lastHeartbeatAt,omitempty"`
	CreatedAt       time.Time `json:"createdAt"`
}

// relayPublicNode 是对外发现接口下发的精简在线节点描述。
type relayPublicNode struct {
	Premium bool `json:"premium"` // 是否为优质中继

	ID         string `json:"id"`
	Name       string `json:"name"`
	Host       string `json:"host"`
	Port       int    `json:"port"`
	Status     string `json:"status"`
	UsedBytes  int64  `json:"usedBytes"`
	QuotaBytes int64  `json:"quotaBytes"`
	Version    string `json:"version,omitempty"`
}

// relayAdminNode 是管理端查看的节点完整视图（不含密钥哈希）。
type relayAdminNode struct {
	OwnerUserID          string `json:"ownerUserId,omitempty"` // 空值表示官方节点，否则为节点归属用户
	OwnerName            string `json:"ownerName,omitempty"`   // 归属用户的显示名称快照
	IsPremium            bool   `json:"isPremium"`             // 仅官方管理员可标记的优质节点
	OnlineSeconds        int64  `json:"onlineSeconds"`         // 累计有效在线秒数
	PendingRewardSeconds int64  `json:"pendingRewardSeconds"`  // 尚未结算的有效在线秒数
	TotalPointsEarned    int64  `json:"totalPointsEarned"`     // 节点累计获得积分

	ID              string    `json:"id"`
	Name            string    `json:"name"`
	Host            string    `json:"host"`
	Port            int       `json:"port"`
	Enabled         bool      `json:"enabled"`
	Status          string    `json:"status"`
	MonthlyQuotaGB  int64     `json:"monthlyQuotaGb"`
	QuotaBytes      int64     `json:"quotaBytes"`
	ResetDay        int       `json:"resetDay"`
	Note            string    `json:"note,omitempty"`
	Draining        bool      `json:"draining"`
	UsedBytes       int64     `json:"usedBytes"`
	PeriodKey       string    `json:"periodKey,omitempty"`
	ActiveConns     int       `json:"activeConns"`
	Version         string    `json:"version,omitempty"`
	LastHeartbeatAt time.Time `json:"lastHeartbeatAt,omitempty"`
	CreatedAt       time.Time `json:"createdAt"`
}

type relayState struct {
	mu    sync.Mutex
	nodes map[string]*relayNode
}

type relayStoreFile struct {
	Nodes []*relayNode `json:"nodes"`
}

func (a *App) relayState() *relayState {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.relay != nil {
		return a.relay
	}
	state := &relayState{nodes: make(map[string]*relayNode)}
	if a.store != nil {
		if raw, err := os.ReadFile(filepath.Join(a.store.dir, "relay-nodes.json")); err == nil && len(raw) <= 4<<20 {
			var file relayStoreFile
			if json.Unmarshal(raw, &file) == nil {
				for _, node := range file.Nodes {
					if node != nil && node.ID != "" {
						if node.ResetDay < 1 || node.ResetDay > 28 {
							node.ResetDay = 1
						}
						if node.Port <= 0 || node.Port > 65535 {
							node.Port = relayDefaultPort
						}
						state.nodes[node.ID] = node
					}
				}
			}
		}
	}
	a.relay = state
	return state
}

func (a *App) persistRelaysLocked(s *relayState) error {
	if a.store == nil {
		return nil
	}
	list := make([]*relayNode, 0, len(s.nodes))
	for _, node := range s.nodes {
		copyNode := *node
		list = append(list, &copyNode)
	}
	sort.Slice(list, func(i, j int) bool {
		return list[i].CreatedAt.Before(list[j].CreatedAt)
	})
	return writeDistributionJSON(filepath.Join(a.store.dir, "relay-nodes.json"), relayStoreFile{Nodes: list})
}

func hashRelayToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func generateRelaySecret(bytesLen int) (string, error) {
	buf := make([]byte, bytesLen)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func relayQuotaBytes(gb int64) int64 {
	if gb <= 0 {
		return 0
	}
	return gb * 1024 * 1024 * 1024
}

func relayIsQuotaDraining(usedBytes, quotaGB int64) bool {
	quota := relayQuotaBytes(quotaGB)
	if quota <= 0 {
		return false
	}
	return float64(usedBytes) >= float64(quota)*relayDrainThreshold
}

func relayEffectiveStatus(node *relayNode, now time.Time) string {
	if !node.Enabled {
		return "disabled"
	}
	if node.LastHeartbeatAt.IsZero() {
		return "pending"
	}
	if now.Sub(node.LastHeartbeatAt) > relayHeartbeatTTL {
		return "offline"
	}
	if node.Draining || relayIsQuotaDraining(node.UsedBytes, node.MonthlyQuotaGB) {
		return "draining"
	}
	if strings.TrimSpace(node.Host) == "" || node.Port < 1024 || node.Port > 65535 {
		return "pending"
	}
	return "online"
}

func isValidPublicRelayHost(host string) bool {
	host = strings.TrimSpace(host)
	if host == "" || len(host) > 253 {
		return false
	}
	if ip := net.ParseIP(host); ip != nil {
		if !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast() {
			return false
		}
		if v4 := ip.To4(); v4 != nil {
			if v4[0] == 0 || v4[0] >= 224 || (v4[0] == 100 && v4[1] >= 64 && v4[1] <= 127) || (v4[0] == 198 && (v4[1] == 18 || v4[1] == 19)) {
				return false
			}
		}
		return true
	}
	if strings.ContainsAny(host, " \t\r\n/\\:@") {
		return false
	}
	lower := strings.ToLower(host)
	for _, suffix := range []string{".local", ".internal", ".localhost", ".lan", ".home", ".localdomain"} {
		if strings.HasSuffix(lower, suffix) {
			return false
		}
	}
	labels := strings.Split(host, ".")
	if len(labels) < 2 {
		return false
	}
	for _, label := range labels {
		if label == "" || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, c := range label {
			if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-') {
				return false
			}
		}
	}
	// 数字末级标签可能被系统当成非标准 IPv4，禁止绕过内网地址检查。
	return strings.ContainsAny(strings.ToLower(labels[len(labels)-1]), "abcdefghijklmnopqrstuvwxyz")
}

func relayOriginHost() string {
	if v := strings.TrimSpace(os.Getenv("AUTOSHIP_RELAY_ORIGIN_HOST")); v != "" {
		return v
	}
	return relayDefaultHost
}

func relayUpstreamAddr() string {
	if v := strings.TrimSpace(os.Getenv("AUTOSHIP_RELAY_UPSTREAM_ADDR")); v != "" {
		return v
	}
	return relayOriginHost() + ":443"
}

func relayInstallCommand(controlOrigin, nodeID, token, host string, port int, quotaGB int64, resetDay int) string {
	// 安装命令中的每个动态参数都按单个 Shell 参数转义。
	quote := func(value string) string { return "'" + strings.ReplaceAll(value, "'", "'\"'\"'") + "'" }
	base := strings.TrimRight(controlOrigin, "/")
	if base == "" {
		base = "https://" + relayOriginHost()
	}
	hostArg := ""
	if strings.TrimSpace(host) != "" {
		hostArg = fmt.Sprintf(" --host %s", quote(strings.TrimSpace(host)))
	}
	return fmt.Sprintf(
		"curl -fsSL https://raw.githubusercontent.com/alove77580/opsdeck/main/scripts/install-relay.sh | sudo bash -s -- --control %s --node-id %s --token %s%s --port %d --target-sni %s --upstream %s --quota-gb %d --reset-day %d",
		quote(base), quote(nodeID), quote(token), hostArg, port, quote(relayOriginHost()), quote(relayUpstreamAddr()), quotaGB, resetDay,
	)
}

func toRelayAdminNode(node *relayNode, now time.Time) relayAdminNode {
	return relayAdminNode{
		OwnerUserID: node.OwnerUserID, OwnerName: node.OwnerName, IsPremium: node.IsPremium, OnlineSeconds: node.OnlineSeconds, PendingRewardSeconds: node.PendingRewardSeconds, TotalPointsEarned: node.TotalPointsEarned,
		ID:              node.ID,
		Name:            node.Name,
		Host:            node.Host,
		Port:            node.Port,
		Enabled:         node.Enabled,
		Status:          relayEffectiveStatus(node, now),
		MonthlyQuotaGB:  node.MonthlyQuotaGB,
		QuotaBytes:      relayQuotaBytes(node.MonthlyQuotaGB),
		ResetDay:        node.ResetDay,
		Note:            node.Note,
		Draining:        node.Draining || relayIsQuotaDraining(node.UsedBytes, node.MonthlyQuotaGB),
		UsedBytes:       node.UsedBytes,
		PeriodKey:       node.PeriodKey,
		ActiveConns:     node.ActiveConns,
		Version:         node.Version,
		LastHeartbeatAt: node.LastHeartbeatAt,
		CreatedAt:       node.CreatedAt,
	}
}

// relayNodesPublicHTTP 对外提供可被 CDN 缓存的在线中继发现清单。
func (a *App) relayNodesPublicHTTP(w http.ResponseWriter, r *http.Request) {
	now := a.now()
	premiumAccess := false
	if u, ok := a.user(r); ok {
		if z, err := a.authzFor(r, u.ID); err == nil && (z.Super || u.Role == "admin") {
			premiumAccess = true
		}
		a.store.mu.RLock()
		sub := a.effectiveSubscriptionLocked(u, now)
		a.store.mu.RUnlock()
		premiumAccess = premiumAccess || (sub.PremiumRelayExpiresAt != nil && sub.PremiumRelayExpiresAt.After(now))
	}
	s := a.relayState()
	s.mu.Lock()
	nodes := make([]relayPublicNode, 0, len(s.nodes))
	for _, node := range s.nodes {
		if (node.IsPremium && !premiumAccess) || relayEffectiveStatus(node, now) != "online" {
			continue
		}
		if !isValidPublicRelayHost(node.Host) {
			continue
		}
		nodes = append(nodes, relayPublicNode{
			Premium:    node.IsPremium,
			ID:         node.ID,
			Name:       node.Name,
			Host:       node.Host,
			Port:       node.Port,
			Status:     "online",
			UsedBytes:  node.UsedBytes,
			QuotaBytes: relayQuotaBytes(node.MonthlyQuotaGB),
			Version:    node.Version,
		})
	}
	s.mu.Unlock()
	sort.Slice(nodes, func(i, j int) bool {
		if nodes[i].Name != nodes[j].Name {
			return nodes[i].Name < nodes[j].Name
		}
		return nodes[i].ID < nodes[j].ID
	})
	w.Header().Set("Cache-Control", "public, max-age=30")
	w.Header().Set("Vary", "Cookie")
	if r.Header.Get("Cookie") != "" || premiumAccess {
		w.Header().Set("Cache-Control", "private, no-store")
	}
	writeJSON(w, 200, map[string]any{
		"premiumAccess": premiumAccess,
		"schemaVersion": 1,
		"originHost":    relayOriginHost(),
		"generatedAt":   now.UTC().Format(time.RFC3339),
		"nodes":         nodes,
	})
}

// relayHeartbeatHTTP 接收中继节点定期心跳与流量统计，自动执行 90% 配额排空。
func (a *App) relayHeartbeatHTTP(w http.ResponseWriter, r *http.Request) {
	auth := strings.TrimSpace(r.Header.Get("Authorization"))
	token := strings.TrimSpace(strings.TrimPrefix(auth, "Bearer "))
	if auth == token || len(token) < 16 {
		fail(w, 401, "缺少有效的中继节点认证令牌")
		return
	}
	var req struct {
		NodeID      string `json:"nodeId"`
		Host        string `json:"host"`
		Port        int    `json:"port"`
		UsedBytes   int64  `json:"usedBytes"`
		PeriodKey   string `json:"periodKey"`
		Draining    bool   `json:"draining"`
		ActiveConns int    `json:"activeConns"`
		Version     string `json:"version"`
	}
	if !decode(w, r, &req) {
		return
	}
	req.NodeID = strings.TrimSpace(req.NodeID)
	if req.NodeID == "" {
		fail(w, 400, "缺少中继节点标识")
		return
	}
	now := a.now()
	s := a.relayState()
	s.mu.Lock()
	node, ok := s.nodes[req.NodeID]
	if !ok {
		s.mu.Unlock()
		fail(w, 404, "中继节点不存在")
		return
	}
	actualHash := hashRelayToken(token)
	if subtle.ConstantTimeCompare([]byte(actualHash), []byte(node.TokenHash)) != 1 {
		s.mu.Unlock()
		fail(w, 401, "中继节点令牌校验失败")
		return
	}
	host := strings.TrimSpace(req.Host)
	if host == "" {
		host = a.clientIP(r)
	}
	if host != "" && isValidPublicRelayHost(host) {
		node.Host = host
	}
	if req.Port >= 1024 && req.Port <= 65535 {
		node.Port = req.Port
	}
	if req.UsedBytes >= 0 {
		node.UsedBytes = req.UsedBytes
	}
	if strings.TrimSpace(req.PeriodKey) != "" {
		node.PeriodKey = strings.TrimSpace(req.PeriodKey)
	}
	if req.ActiveConns >= 0 {
		node.ActiveConns = req.ActiveConns
	}
	if v := strings.TrimSpace(req.Version); v != "" && len(v) <= 40 {
		node.Version = v
	}
	node.Draining = req.Draining || relayIsQuotaDraining(node.UsedBytes, node.MonthlyQuotaGB)
	node.LastHeartbeatAt = now
	if err := a.creditRelayUptimeLocked(node, now); err != nil {
		s.mu.Unlock()
		fail(w, 500, "结算中继积分失败，请重试")
		return
	}
	status := relayEffectiveStatus(node, now)
	quotaGB := node.MonthlyQuotaGB
	resetDay := node.ResetDay
	enabled := node.Enabled
	draining := node.Draining
	err := a.persistRelaysLocked(s)
	s.mu.Unlock()
	if err != nil {
		fail(w, 500, "保存中继心跳失败")
		return
	}

	writeJSON(w, 200, map[string]any{
		"ok":             true,
		"status":         status,
		"enabled":        enabled,
		"draining":       draining,
		"monthlyQuotaGb": quotaGB,
		"resetDay":       resetDay,
		"originHost":     relayOriginHost(),
	})
}

func validateRelayName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || len([]rune(name)) > 48 {
		return "", errors.New("地区与线路名称不能为空且不超过 48 个字符")
	}
	return name, nil
}

// adminRelaysHTTP 提供商业化管理员对官方中继池的查询与新增能力。
func (a *App) adminRelaysHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	a.relayCollectionHTTP(w, r, nil)
}
func (a *App) accountRelaysHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	a.relayCollectionHTTP(w, r, &u)
}
func (a *App) relayCollectionHTTP(w http.ResponseWriter, r *http.Request, owner *User) {
	ps := a.pointsState()
	ps.mu.Lock()
	config := ps.Config
	loadErr := ps.loadErr
	ps.mu.Unlock()
	if loadErr != nil {
		fail(w, 500, loadErr.Error())
		return
	}
	now := a.now()
	s := a.relayState()
	if r.Method == http.MethodGet {
		s.mu.Lock()
		items := make([]relayAdminNode, 0, len(s.nodes))
		for _, node := range s.nodes {
			if owner == nil || node.OwnerUserID == owner.ID {
				items = append(items, toRelayAdminNode(node, now))
			}
		}
		s.mu.Unlock()
		sort.Slice(items, func(i, j int) bool {
			return items[i].CreatedAt.After(items[j].CreatedAt)
		})
		writeJSON(w, 200, map[string]any{
			"maxUserRelays": config.MaxRelaysPerUser, "config": config, "count": len(items),
			"originHost": relayOriginHost(),
			"nodes":      items,
		})
		return
	}
	if r.Method == http.MethodPost {
		var req struct {
			IsPremium      bool   `json:"isPremium"` // 仅官方管理员可标记的优质节点
			Name           string `json:"name"`
			Host           string `json:"host"`
			Port           int    `json:"port"`
			MonthlyQuotaGB int64  `json:"monthlyQuotaGb"`
			ResetDay       int    `json:"resetDay"`
			Note           string `json:"note"`
		}
		if !decode(w, r, &req) {
			return
		}
		if owner != nil && req.IsPremium {
			fail(w, 403, "优质中继仅限官方管理员设置与标记")
			return
		}
		name, err := validateRelayName(req.Name)
		if err != nil {
			fail(w, 400, err.Error())
			return
		}
		if req.Port == 0 {
			req.Port = relayDefaultPort
		}
		if req.Port < 1024 || req.Port > 65535 {
			fail(w, 400, "中继端口需在 1024-65535 之间（避开 80/443 等特权端口）")
			return
		}
		host := strings.TrimSpace(req.Host)
		if (owner != nil || host != "") && !isValidPublicRelayHost(host) {
			fail(w, 400, "中继公网地址无效，不能为内网或本机地址")
			return
		}
		if req.MonthlyQuotaGB < 0 || req.MonthlyQuotaGB > 1000000 {
			fail(w, 400, "月度流量上限数值无效")
			return
		}
		if req.ResetDay == 0 {
			req.ResetDay = 1
		}
		if req.ResetDay < 1 || req.ResetDay > 28 {
			fail(w, 400, "每月流量重置日需在 1-28 日之间")
			return
		}
		note := strings.TrimSpace(req.Note)
		if len([]rune(note)) > 200 {
			fail(w, 400, "备注不能超过 200 个字符")
			return
		}
		idSuffix, err := generateRelaySecret(6)
		if err != nil {
			fail(w, 500, "生成节点标识失败")
			return
		}
		token, err := generateRelaySecret(24)
		if err != nil {
			fail(w, 500, "生成节点密钥失败")
			return
		}
		node := &relayNode{
			IsPremium:      req.IsPremium,
			ID:             "rly_" + idSuffix,
			Name:           name,
			Host:           host,
			Port:           req.Port,
			Enabled:        true,
			MonthlyQuotaGB: req.MonthlyQuotaGB,
			ResetDay:       req.ResetDay,
			Note:           note,
			TokenHash:      hashRelayToken(token),
			CreatedAt:      now,
		}
		s.mu.Lock()
		if owner != nil {
			count := 0
			for _, existing := range s.nodes {
				if existing.OwnerUserID == owner.ID {
					count++
				}
			}
			if count >= config.MaxRelaysPerUser {
				s.mu.Unlock()
				fail(w, 400, "已达到每用户中继节点数量上限")
				return
			}
			node.OwnerUserID = owner.ID
			node.OwnerName = userDisplay(*owner)
			node.IsPremium = false
		}
		s.nodes[node.ID] = node
		if err := a.persistRelaysLocked(s); err != nil {
			delete(s.nodes, node.ID)
			s.mu.Unlock()
			fail(w, 500, "保存中继节点失败")
			return
		}
		adminView := toRelayAdminNode(node, now)
		s.mu.Unlock()

		controlOrigin := "https://" + relayOriginHost()
		if r.Host != "" && !strings.HasPrefix(r.Host, "127.0.0.1") && !strings.HasPrefix(r.Host, "localhost") {
			scheme := "https"
			if r.TLS == nil && strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "http") {
				scheme = "http"
			}
			controlOrigin = scheme + "://" + r.Host
		}
		writeJSON(w, 200, map[string]any{
			"node":           adminView,
			"token":          token,
			"installCommand": relayInstallCommand(controlOrigin, node.ID, token, node.Host, node.Port, node.MonthlyQuotaGB, node.ResetDay),
		})
		return
	}
	fail(w, 405, "不支持的请求方法")
}

// adminRelayItemHTTP 提供单个中继节点的编辑、启停、重置令牌与删除。
func (a *App) adminRelayItemHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	a.relayItemHTTP(w, r, nil)
}
func (a *App) accountRelayItemHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	a.relayItemHTTP(w, r, &u)
}
func (a *App) relayItemHTTP(w http.ResponseWriter, r *http.Request, owner *User) {
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		fail(w, 400, "缺少中继节点标识")
		return
	}
	now := a.now()
	s := a.relayState()
	if r.Method == http.MethodDelete {
		s.mu.Lock()
		old, ok := s.nodes[id]
		if !ok {
			s.mu.Unlock()
			fail(w, 404, "中继节点不存在")
			return
		}
		if owner != nil && old.OwnerUserID != owner.ID {
			s.mu.Unlock()
			fail(w, 403, "只能管理自己的中继节点")
			return
		}
		delete(s.nodes, id)
		if err := a.persistRelaysLocked(s); err != nil {
			s.nodes[id] = old
			s.mu.Unlock()
			fail(w, 500, "删除中继节点失败")
			return
		}
		s.mu.Unlock()
		writeJSON(w, 200, map[string]bool{"ok": true})
		return
	}
	if r.Method == http.MethodPatch {
		var req struct {
			IsPremium      *bool   `json:"isPremium"` // 仅官方管理员可标记的优质节点
			Name           *string `json:"name"`
			Host           *string `json:"host"`
			Port           *int    `json:"port"`
			Enabled        *bool   `json:"enabled"`
			MonthlyQuotaGB *int64  `json:"monthlyQuotaGb"`
			ResetDay       *int    `json:"resetDay"`
			Note           *string `json:"note"`
			RotateToken    bool    `json:"rotateToken"`
		}
		if !decode(w, r, &req) {
			return
		}
		if owner != nil && req.IsPremium != nil && *req.IsPremium {
			fail(w, 403, "优质中继仅限官方管理员设置与标记")
			return
		}
		s.mu.Lock()
		node, ok := s.nodes[id]
		if !ok {
			s.mu.Unlock()
			fail(w, 404, "中继节点不存在")
			return
		}
		if owner != nil && node.OwnerUserID != owner.ID {
			s.mu.Unlock()
			fail(w, 403, "只能管理自己的中继节点")
			return
		}
		original := node
		backup := *node
		candidate := *node
		node = &candidate
		if owner == nil && req.IsPremium != nil {
			node.IsPremium = *req.IsPremium
		}
		if req.Name != nil {
			name, err := validateRelayName(*req.Name)
			if err != nil {
				s.mu.Unlock()
				fail(w, 400, err.Error())
				return
			}
			node.Name = name
		}
		if req.Host != nil {
			host := strings.TrimSpace(*req.Host)
			if (owner != nil || host != "") && !isValidPublicRelayHost(host) {
				s.mu.Unlock()
				fail(w, 400, "中继公网地址无效")
				return
			}
			node.Host = host
		}
		if req.Port != nil {
			if *req.Port < 1024 || *req.Port > 65535 {
				s.mu.Unlock()
				fail(w, 400, "中继端口需在 1024-65535 之间")
				return
			}
			node.Port = *req.Port
		}
		if req.Enabled != nil {
			node.Enabled = *req.Enabled
		}
		if req.MonthlyQuotaGB != nil {
			if *req.MonthlyQuotaGB < 0 || *req.MonthlyQuotaGB > 1000000 {
				s.mu.Unlock()
				fail(w, 400, "月度流量上限数值无效")
				return
			}
			node.MonthlyQuotaGB = *req.MonthlyQuotaGB
			node.Draining = relayIsQuotaDraining(node.UsedBytes, node.MonthlyQuotaGB)
		}
		if req.ResetDay != nil {
			if *req.ResetDay < 1 || *req.ResetDay > 28 {
				s.mu.Unlock()
				fail(w, 400, "每月流量重置日需在 1-28 日之间")
				return
			}
			node.ResetDay = *req.ResetDay
		}
		if req.Note != nil {
			note := strings.TrimSpace(*req.Note)
			if len([]rune(note)) > 200 {
				s.mu.Unlock()
				fail(w, 400, "备注不能超过 200 个字符")
				return
			}
			node.Note = note
		}
		var newToken, installCmd string
		if req.RotateToken {
			tok, err := generateRelaySecret(24)
			if err != nil {
				*node = backup
				s.mu.Unlock()
				fail(w, 500, "重置中继令牌失败")
				return
			}
			node.TokenHash = hashRelayToken(tok)
			newToken = tok
			installCmd = relayInstallCommand("https://"+relayOriginHost(), node.ID, newToken, node.Host, node.Port, node.MonthlyQuotaGB, node.ResetDay)
		}
		if !node.Enabled || node.Host != backup.Host || node.Port != backup.Port {
			node.LastValidTickAt = time.Time{}
		}
		*original = *node
		if err := a.persistRelaysLocked(s); err != nil {
			*original = backup
			s.mu.Unlock()
			fail(w, 500, "更新中继节点失败")
			return
		}
		view := toRelayAdminNode(node, now)
		s.mu.Unlock()
		resp := map[string]any{"node": view}
		if newToken != "" {
			resp["token"] = newToken
			resp["installCommand"] = installCmd
		}
		writeJSON(w, 200, resp)
		return
	}
	fail(w, 405, "不支持的请求方法")
}

// parseRelayPort 提供端口字符串安全解析（供测试和扩展调用）。
func parseRelayPort(raw string) int {
	n, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || n < 1024 || n > 65535 {
		return relayDefaultPort
	}
	return n
}
