// 作者：Lethe；创建日期：2026-10-28。
package app

import (
	"errors"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
)

var aiIdentifier = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,128}$`)

// RegisterAI 注册独立 AI 接口，并结束重启前的等待记录，绝不自动重复付费请求。
func (a *App) RegisterAI(m *http.ServeMux) {
	a.route(m, "POST /api/ai/records/{record}/stop", "ai.use", a.aiStopAgent)
	a.route(m, "GET /api/ai/agent-capabilities", "ai.use", a.aiAgentCapabilities)

	a.recoverAIRecords()
	a.route(m, "GET /api/ai/memories", "ai.use", a.aiListMemories)
	a.route(m, "POST /api/ai/memories", "ai.use", a.aiCreateMemory)
	a.route(m, "PUT /api/ai/memories/{memory}", "ai.use", a.aiEditMemory)
	a.route(m, "DELETE /api/ai/memories/{memory}", "ai.use", a.aiDeleteMemory)
	a.route(m, "POST /api/ai/memory-settings", "ai.use", a.aiSaveMemorySettings)
	a.route(m, "GET /api/ai/memory-settings", "ai.manage", a.aiListAccountMemorySettings)
	a.route(m, "GET /api/ai/config", "ai.use", a.aiGetConfig)
	a.route(m, "POST /api/ai/config", "ai.use", a.aiSaveConfig)
	a.route(m, "POST /api/ai/models", "ai.use", a.aiListModels)
	a.route(m, "POST /api/ai/test", "ai.use", a.aiTest)
	a.route(m, "POST /api/ai/images", "ai.use", a.aiUploadImage)
	a.route(m, "GET /api/ai/images/{image}", "ai.use", a.aiGetImage)
	a.route(m, "DELETE /api/ai/images/{image}", "ai.use", a.aiDeleteDraftImage)
	a.route(m, "GET /api/ai/records", "ai.use", a.aiListRecords)
	a.route(m, "GET /api/ai/records/{record}", "ai.use", a.aiGetRecord)
	a.route(m, "DELETE /api/ai/records/{record}", "ai.use", a.aiDeleteHistory)
	a.route(m, "DELETE /api/ai/conversations", "ai.use", a.aiDeleteHistory)
	a.route(m, "DELETE /api/ai/conversations/{conversation}", "ai.use", a.aiDeleteHistory)
	a.route(m, "POST /api/ai/questions/preview", "ai.use", a.aiPreview)
	a.route(m, "POST /api/ai/questions", "ai.use", a.aiQuestion)
	a.route(m, "GET /api/ai/conversations", "ai.use", a.aiListConversations)
	a.route(m, "POST /api/ai/conversations", "ai.use", a.aiCreateConversation)
	a.route(m, "GET /api/ai/conversations/{conversation}", "ai.use", a.aiGetConversation)
	a.route(m, "POST /api/ai/conversations/{conversation}/messages", "ai.use", a.aiSendMessage)
	a.route(m, "GET /api/ai/preferences", "", a.aiGetPreferences)
	a.route(m, "POST /api/ai/preferences", "", a.aiSavePreferences)
}

func aiBaseURL(value string) (string, error) {
	u, err := url.Parse(strings.TrimRight(strings.TrimSpace(value), "/"))
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Scheme != "http" && u.Scheme != "https") || len(value) > 2048 {
		return "", errors.New("请填写不含账号密码、查询参数和片段的 HTTP/HTTPS 接口地址")
	}
	if ip := net.ParseIP(u.Hostname()); ip != nil && !outboundIPAllowed(ip) {
		return "", errors.New("接口地址指向内网或特殊地址，请由管理员配置允许网段")
	}
	u.Path = strings.TrimSuffix(u.Path, "/chat/completions")
	u.Path = strings.TrimSuffix(u.Path, "/responses")
	u.Path = strings.TrimSuffix(u.Path, "/models")
	u.Path = strings.TrimRight(u.Path, "/")
	if u.Path == "" {
		u.Path = "/v1"
	}
	return strings.TrimRight(u.String(), "/"), nil
}

func aiPublicConfig(config AIConfig) AIConfig {
	config.Providers = append([]AIProvider{}, config.Providers...)
	for i := range config.Providers {
		config.Providers[i].HasAPIKey = config.Providers[i].Secret != ""
		config.Providers[i].Secret, config.Providers[i].APIKey = "", ""
		config.Providers[i].Models = append([]AIModel{}, config.Providers[i].Models...)
		for j, model := range config.Providers[i].Models {
			config.Providers[i].Models[j] = AIModel{ID: model.ID, Enabled: model.Enabled}
		}
	}
	return config
}

func (a *App) aiGetConfig(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	a.store.mu.Lock()
	config := aiPublicConfig(a.aiAccountConfigLocked(u.ID))
	a.store.mu.Unlock()
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, config)
}

func (a *App) aiSaveConfig(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in AIConfig
	if !decode(w, r, &in) {
		return
	}
	if len(in.Providers) > 30 {
		fail(w, 400, "最多配置 30 个模型平台")
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	old, existed := a.store.state.AIConfigs[u.ID]
	previous := map[string]AIProvider{}
	for _, provider := range old.Providers {
		previous[provider.ID] = provider
	}
	seen := map[string]bool{}
	defaultOK := len(in.Providers) == 0 && in.DefaultProviderID == "" && in.DefaultModelID == ""
	for i := range in.Providers {
		p := &in.Providers[i]
		p.Name = strings.TrimSpace(p.Name)
		if p.ID == "" {
			p.ID = newID()
		}
		if !aiIdentifier.MatchString(p.ID) || seen[p.ID] || p.Name == "" || len(p.Name) > 240 || len(p.Models) > 500 {
			fail(w, 400, "平台编号、名称或模型数量无效")
			return
		}
		seen[p.ID] = true
		base, err := aiBaseURL(p.BaseURL)
		if err != nil {
			fail(w, 400, err.Error())
			return
		}
		p.BaseURL = base
		p.Secret = previous[p.ID].Secret
		if p.APIKey != "" {
			if len(p.APIKey) > 4096 || strings.ContainsAny(p.APIKey, "\r\n") {
				fail(w, 400, "API Key 格式无效")
				return
			}
			p.Secret, err = a.store.encrypt(Credentials{Password: p.APIKey})
			if err != nil {
				fail(w, 500, "API Key 加密失败")
				return
			}
		} else if p.Secret == "" || (previous[p.ID].BaseURL != "" && previous[p.ID].BaseURL != p.BaseURL) {
			fail(w, 400, "新增平台或变更接口地址时请重新填写 API Key")
			return
		}
		p.APIKey, p.HasAPIKey = "", true
		models := map[string]bool{}
		for j := range p.Models {
			model := &p.Models[j]
			model.ID = strings.TrimSpace(model.ID)
			if model.ID == "" || len(model.ID) > 256 || strings.ContainsAny(model.ID, "\r\n\x00") || models[model.ID] {
				fail(w, 400, "模型编号为空、重复或过长")
				return
			}
			models[model.ID] = true
			// 模型配置只保留编号和启用状态，不接收或估算单价。
			*model = AIModel{ID: model.ID, Enabled: model.Enabled}
			if p.ID == in.DefaultProviderID && model.ID == in.DefaultModelID && model.Enabled {
				defaultOK = true
			}
		}
	}
	if !defaultOK {
		fail(w, 400, "请从启用的模型中指定一个默认模型")
		return
	}
	if a.store.state.AIConfigs == nil {
		a.store.state.AIConfigs = map[string]AIConfig{}
	}
	a.store.state.AIConfigs[u.ID] = in
	if a.store.saveLocked() != nil {
		if existed {
			a.store.state.AIConfigs[u.ID] = old
		} else {
			delete(a.store.state.AIConfigs, u.ID)
		}
		fail(w, 500, "AI 配置保存失败")
		return
	}
	writeJSON(w, 200, aiPublicConfig(in))
}

type aiProbeInput struct {
	ProviderID string `json:"providerId"` // 使用已保存密钥的平台编号，可为空
	BaseURL    string `json:"baseUrl"`    // 保存前测试使用的基础地址
	APIKey     string `json:"apiKey"`     // 保存前测试使用的明文密钥，仅存在内存
	Model      string `json:"model"`      // 测试指定模型编号
}

func (a *App) aiProbeProvider(actorID string, in aiProbeInput) (AIProvider, string, error) {
	a.store.mu.Lock()
	var provider AIProvider
	for _, candidate := range a.aiAccountConfigLocked(actorID).Providers {
		if candidate.ID == in.ProviderID {
			provider = candidate
			break
		}
	}
	a.store.mu.Unlock()
	if in.ProviderID != "" && provider.ID == "" {
		return provider, "", errors.New("模型配置不存在或不属于当前账号")
	}
	base := provider.BaseURL
	if in.BaseURL != "" {
		value, err := aiBaseURL(in.BaseURL)
		if err != nil {
			return provider, "", err
		}
		if provider.BaseURL != "" && value != provider.BaseURL && in.APIKey == "" {
			return provider, "", errors.New("接口地址已变化，请填写新地址对应的 API Key")
		}
		base = value
	}
	if base == "" {
		return provider, "", errors.New("请先填写接口地址")
	}
	key := in.APIKey
	if key == "" && provider.Secret != "" {
		secret, err := a.store.decrypt(provider.Secret)
		if err != nil {
			return provider, "", errors.New("已保存密钥无法解密，请重新填写")
		}
		key = secret.Password
	}
	if key == "" || len(key) > 4096 || strings.ContainsAny(key, "\r\n") {
		return provider, "", errors.New("请填写有效 API Key")
	}
	provider.BaseURL = base
	if provider.Name == "" {
		provider.Name = "未保存的接口测试"
	}
	if provider.ID == "" {
		provider.ID = "unsaved"
	}
	return provider, key, nil
}

func (a *App) aiListModels(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in aiProbeInput
	if !decode(w, r, &in) {
		return
	}
	p, key, err := a.aiProbeProvider(u.ID, in)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	data, err := aiRequest(r.Context(), p.BaseURL+"/models", key, nil)
	if err != nil {
		fail(w, 502, err.Error()+"；可手动填写模型编号")
		return
	}
	models, err := aiModelsFromResponse(data)
	if err != nil {
		fail(w, 502, err.Error())
		return
	}
	sort.Strings(models)
	details := make([]AIModel, 0, len(models))
	for _, id := range models {
		details = append(details, AIModel{ID: id})
	}
	writeJSON(w, 200, map[string]any{"models": models, "modelDetails": details})
}

func (a *App) recoverAIRecords() {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	old := a.store.state.AIRecords
	next := append([]AIRecord{}, old...)
	changed := false
	for i := range next {
		if next[i].Status == "queued" || next[i].Status == "running" {
			now := time.Now()
			next[i].Status, next[i].Error, next[i].Finished = "interrupted", "工具重启，原模型请求的结果与用量未知；未自动重新提交，请按需重新询问", &now
			changed = true
		}
	}
	if changed {
		a.store.state.AIRecords = next
		if a.store.saveLocked() != nil {
			a.store.state.AIRecords = old
		}
	}
}
