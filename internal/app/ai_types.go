// 作者：Lethe；创建日期：2026-10-28。
package app

import "time"

type AIModel struct {
	ID                  string     `json:"id"`                            // 接口实际接受的模型编号，支持手工填写
	Enabled             bool       `json:"enabled"`                       // 是否允许在询问时选择此模型
	InputPrice          *float64   `json:"inputPrice"`                    // 自动获取的每百万输入 Token 参考价，空值表示未知
	OutputPrice         *float64   `json:"outputPrice"`                   // 自动获取的每百万输出 Token 参考价，空值表示未知
	Currency            string     `json:"currency"`                      // 上游或官方报价声明的币种，缺失时保持未知
	InputPriceMin       *float64   `json:"inputPriceMin,omitempty"`       // 每百万输入 Token 的最低参考价，分时计费时使用
	OutputPriceMin      *float64   `json:"outputPriceMin,omitempty"`      // 每百万输出 Token 的最低参考价，分时计费时使用
	CachedInputPrice    *float64   `json:"cachedInputPrice,omitempty"`    // 每百万缓存读取 Token 的参考单价
	CachedInputPriceMin *float64   `json:"cachedInputPriceMin,omitempty"` // 每百万缓存读取 Token 的最低参考价
	CacheWritePrice     *float64   `json:"cacheWritePrice,omitempty"`     // 每百万缓存写入 Token 的参考单价
	RequestPrice        *float64   `json:"requestPrice,omitempty"`        // 每次请求的固定参考费用
	PriceSource         string     `json:"priceSource,omitempty"`         // 服务端自动获取的定价来源，不接受客户端自行设置
	PriceUpdatedAt      *time.Time `json:"priceUpdatedAt,omitempty"`      // 自动参考价格的获取时间
}

type AIProvider struct {
	ID        string    `json:"id"`               // 接口配置唯一编号
	Name      string    `json:"name"`             // 当前账号定义的平台显示名称
	BaseURL   string    `json:"baseUrl"`          // OpenAI 兼容接口的基础地址
	Secret    string    `json:"secret,omitempty"` // API Key 的主密钥加密封装，公开响应中移除
	HasAPIKey bool      `json:"hasApiKey"`        // 是否已保存密钥，不返回密钥明文
	APIKey    string    `json:"apiKey,omitempty"` // 仅接收保存请求中的新密钥，不进入持久化配置
	Models    []AIModel `json:"models"`           // 已启用或保留的模型及单价配置
}

type AIConfig struct {
	Providers         []AIProvider `json:"providers"`         // 当前账号已配置的平台列表
	DefaultProviderID string       `json:"defaultProviderId"` // 默认平台编号
	DefaultModelID    string       `json:"defaultModelId"`    // 默认模型编号，必须为启用模型
}

type AIRecord struct {
	AgentSteps       []AIAgentStep   `json:"agentSteps,omitempty"`       // 本轮工具执行过程，不保存工具参数和敏感原文
	ReleaseGrant     *AIReleaseGrant `json:"releaseGrant,omitempty"`     // 用户本轮明确选择的发布范围
	AllowCodeWrite   bool            `json:"allowCodeWrite,omitempty"`   // 用户本轮授权修改当前容器项目源码
	ReleaseAttempted bool            `json:"releaseAttempted,omitempty"` // 发布提交已尝试，防止同轮重复操作
	AgentTaskID      string          `json:"agentTaskId,omitempty"`      // 本轮受理的发布任务编号
	AgentStopped     bool            `json:"agentStopped,omitempty"`     // 停止智能体不取消已受理发布
	AgentChanges     []AIAgentChange `json:"agentChanges,omitempty"`     // 源码修改路径及前后校验值

	MemoryIDs        []string    `json:"memoryIds,omitempty"`        // 本轮实际携带的已确认记忆编号，不保存额外正文副本
	CaptureMemory    bool        `json:"captureMemory,omitempty"`    // 本次请求是否附加候选记忆提取协议
	MemoryNote       string      `json:"memoryNote,omitempty"`       // 候选提取结果说明，不影响问答成功状态
	Images           []AIImage   `json:"images,omitempty"`           // 本轮已确认发送的本机图片，历史记录只保存元数据
	ConversationID   string      `json:"conversationId,omitempty"`   // 所属本地连续会话编号，不发送给外部平台
	RequestID        string      `json:"requestId,omitempty"`        // 客户端本次发送的幂等编号，避免重试产生重复付费
	ContextNote      string      `json:"contextNote,omitempty"`      // 本轮上下文保留和截断范围说明
	Messages         []AIMessage `json:"-"`                          // 本次已校验的上下文快照，仅在后台调用内存中使用
	ID               string      `json:"id"`                         // 每次后台询问或连通测试的唯一编号
	ActorID          string      `json:"actorId"`                    // 发起账号固定编号，用于权限与通知归属
	Actor            string      `json:"actor"`                      // 发起账号用户名快照
	ActorName        string      `json:"actorName,omitempty"`        // 操作人显示姓名，未填写时为用户名
	TaskID           string      `json:"taskId,omitempty"`           // 关联发布或容器任务编号
	Kind             string      `json:"kind"`                       // question 故障询问，test 连通性测试
	ProviderID       string      `json:"providerId"`                 // 实际使用的平台编号
	ProviderName     string      `json:"providerName"`               // 提问时的平台名称快照
	Model            string      `json:"model"`                      // 实际提交给接口的模型编号
	Prompt           string      `json:"prompt"`                     // 用户确认并脱敏后的问题内容
	Answer           string      `json:"answer"`                     // 模型返回的文本回答
	Status           string      `json:"status"`                     // queued、running、succeeded、failed、interrupted
	Error            string      `json:"error,omitempty"`            // 不包含认证资料的失败说明
	Created          time.Time   `json:"created"`                    // 请求受理时间
	Finished         *time.Time  `json:"finished,omitempty"`         // 请求结束时间，等待中为空
	InputTokens      *int64      `json:"inputTokens,omitempty"`      // 接口实际返回的输入 Token，未返回时为空
	OutputTokens     *int64      `json:"outputTokens,omitempty"`     // 接口实际返回的输出 Token，未返回时为空
	TotalTokens      *int64      `json:"totalTokens,omitempty"`      // 接口实际返回的总 Token，未返回时为空
	EstimatedCost    *float64    `json:"estimatedCost,omitempty"`    // 上游返回费用或自动参考价估算上限，信息不足时为空
	EstimatedCostMin *float64    `json:"estimatedCostMin,omitempty"` // 分时或缓存信息不完整时的最低估算费用
	CostSource       string      `json:"costSource,omitempty"`       // upstream 为上游返回，auto_pricing 为自动参考价估算，空值兼容旧记录
	PriceSource      string      `json:"priceSource,omitempty"`      // 估算采用的模型列表或官方价格来源
	Currency         string      `json:"currency"`                   // 本次费用估算币种，不进行隐式汇率换算
	InputPrice       *float64    `json:"inputPrice"`                 // 提问时每百万输入 Token 单价快照
	OutputPrice      *float64    `json:"outputPrice"`                // 提问时每百万输出 Token 单价快照
	ElapsedMS        int64       `json:"elapsedMs,omitempty"`        // 后台接口调用耗时，单位毫秒
	ModelElapsedMS   int64       `json:"modelElapsedMs,omitempty"`   // 模型请求累计耗时，计算平均输出速度时排除工具耗时
	Fingerprint      string      `json:"fingerprint,omitempty"`      // 同一故障上下文的内容摘要，用于防重复询问
}
