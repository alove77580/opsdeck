// 作者：Lethe；创建日期：2026-10-12。
package app

import "time"

type ManualSiteBinding struct {
	ID      string   `json:"id"`      // 手动绑定站点的稳定唯一标识
	Name    string   `json:"name"`    // 站点显示名称
	Domains []string `json:"domains"` // 绑定的域名列表，仅用于展示和检索
	Path    string   `json:"path"`    // 站点静态内容目录绝对路径
}

type Server struct {
	WorkspaceID string `json:"workspaceId,omitempty"` // 资源所属工作区

	JarConcurrency int `json:"jarConcurrency"` // JAR 发布并发上限；零表示自动推荐，手动范围为一至十六

	ID               string              `json:"id"`                         // 资源唯一编号；服务器、账号、安装包和任务使用随机编号
	Name             string              `json:"name"`                       // 资源显示名称
	Host             string              `json:"host"`                       // SSH 服务器的 IP 或主机名
	Port             int                 `json:"port"`                       // SSH 端口，取值 1–65535
	Username         string              `json:"username"`                   // 登录用户名
	Fingerprint      string              `json:"fingerprint"`                // 管理员核对后的 SSH 主机公钥 SHA-256 指纹
	BackupDir        string              `json:"backupDir"`                  // 目标服务器上的指定备份目录；空值表示自动选择
	JarDir           string              `json:"jarDir"`                     // 旧版单目录字段，兼容已有配置与客户端
	JarDirs          []string            `json:"jarDirs"`                    // 目标服务器上各项目的 JAR 目录，按配置顺序发现
	AllowedSiteRoots []string            `json:"allowedSiteRoots,omitempty"` // 允许发布的站点根目录白名单
	ManualSites      []ManualSiteBinding `json:"manualSites,omitempty"`      // 管理员手动绑定的站点列表
	Production       bool                `json:"production"`                 // 是否为生产环境；用于全站警示与操作前确认
	ReadOnly         bool                `json:"readOnly"`                   // 只读开关；启用时禁止发布和恢复
	Secret           string              `json:"secret,omitempty"`           // AES-GCM 加密后的 SSH 认证资料；不返回给前端
	HasCredentials   bool                `json:"hasCredentials"`             // 是否已保存认证资料，供前端展示
}

// jarDirectories 兼容旧版单目录；多目录配置存在时以新配置为准，未配置时返回空切片。
func (s Server) jarDirectories() []string {
	if len(s.JarDirs) > 0 {
		return append([]string(nil), s.JarDirs...)
	}
	if s.JarDir != "" {
		return []string{s.JarDir}
	}
	return []string{}
}

type Credentials struct {
	Password   string `json:"password"`   // SSH 密码，仅在加密前短暂保存在内存中
	PrivateKey string `json:"privateKey"` // SSH 私钥原文，与其他认证资料一起加密保存
	Passphrase string `json:"passphrase"` // SSH 私钥口令，与其他认证资料一起加密保存
}
type User struct {
	Name         string `json:"name,omitempty"`         // 可选姓名，显示操作人时优先于用户名，不参与登录和权限判断
	ID           string `json:"id"`                     // 资源唯一编号；服务器、账号、安装包和任务使用随机编号
	Username     string `json:"username"`               // 登录用户名
	Email        string `json:"email,omitempty"`        // 绑定邮箱，用于云端注册、找回密码与订阅展示
	Avatar       string `json:"avatar,omitempty"`       // 自定义头像 Data URL（PNG/JPEG/WebP，受体积上限约束）
	Role         string `json:"role"`                   // 账号角色：admin 管理员、operator 操作员、viewer 只读
	Disabled     bool   `json:"disabled,omitempty"`     // 是否已禁用；禁用账号拒绝登录且现有会话失效
	PasswordHash string `json:"passwordHash,omitempty"` // 管理员账号密码的 bcrypt 哈希；不返回给前端
}

// SMTPConfig 保存商业管理后台配置的邮件发信参数，密码密文存储不返回给前端。
type SMTPConfig struct {
	Host      string `json:"host,omitempty"`      // SMTP 服务器主机
	Port      int    `json:"port,omitempty"`      // SMTP 端口（465 隐式 TLS / 587 STARTTLS）
	Username  string `json:"username,omitempty"`  // SMTP 登录账号
	Secret    string `json:"secret,omitempty"`    // AES-GCM 加密后的 SMTP 密码或授权码，不返回给前端
	HasSecret bool   `json:"hasSecret,omitempty"` // 是否已保存密码，仅用于接口展示
	From      string `json:"from,omitempty"`      // 发件人邮箱地址
	FromName  string `json:"fromName,omitempty"`  // 发件人显示名称
	UseTLS    bool   `json:"useTLS,omitempty"`    // 是否强制使用隐式 TLS（端口 465 自动开启）
}

// CaptchaConfig 保存商业管理后台配置的人机验证方式与 Cloudflare Turnstile 密钥（密钥密文存储不返回给前端）。
type CaptchaConfig struct {
	Provider         string `json:"provider,omitempty"`         // builtin / turnstile / off
	TurnstileSiteKey string `json:"turnstileSiteKey,omitempty"` // Cloudflare Turnstile 站点公钥
	TurnstileSecret  string `json:"turnstileSecret,omitempty"`  // AES-GCM 加密后的 Secret Key，不返回给前端
	HasSecret        bool   `json:"hasSecret,omitempty"`        // 是否已保存密钥，仅用于接口展示
}

// UserSubscription 记录云端模式或商业化账号的订阅套餐、额度与权益。
type UserSubscription struct {
	MaxCreateOrgs int `json:"maxCreateOrgs"` // 可创建组织上限，零表示不限
	MaxJoinOrgs   int `json:"maxJoinOrgs"`   // 可加入组织上限，零表示不限
	MaxOrgMembers int `json:"maxOrgMembers"` // 每个组织成员上限，零表示不限

	BonusServers           int        `json:"bonusServers,omitempty"`          // 永久额外服务器数
	BonusDevices           int        `json:"bonusDevices,omitempty"`          // 永久额外在线设备数
	PremiumRelayExpiresAt  *time.Time `json:"premiumRelayExpiresAt,omitempty"` // 优质中继自动连接到期时间
	PointsBalance          int64      `json:"pointsBalance,omitempty"`         // 当前可用积分
	BaseMaxServers         int        `json:"baseMaxServers"`                  // 套餐基础服务器上限
	BaseMaxDevices         int        `json:"baseMaxDevices"`                  // 套餐基础设备上限
	quotaApplied           bool       // 内存视图是否已叠加永久配额
	UserID                 string     `json:"userId"`                           // 对应账号编号
	Email                  string     `json:"email,omitempty"`                  // 绑定邮箱快照
	Plan                   string     `json:"plan"`                             // 套餐等级：free / pro / team / enterprise
	ExpiresAt              *time.Time `json:"expiresAt,omitempty"`              // 订阅到期时间，免费版或永久授权可为空
	BillingPriceCents      int        `json:"billingPriceCents,omitempty"`      // 合并后的计费基准价值，单位分，用于跨套餐价值折算
	BillingDurationSeconds int64      `json:"billingDurationSeconds,omitempty"` // 价格对应的有效秒数，续期后按剩余价值合并计费基准
	MaxServers             int        `json:"maxServers"`                       // 服务器上限（0 或负数表示不限）
	MaxDevices             int        `json:"maxDevices"`                       // 设备上限（0 或负数表示不限）
	AIQuotaMonthly         int        `json:"aiQuotaMonthly"`                   // 每月 AI 额度（0 或负数表示不限）
	AIUsedThisMonth        int        `json:"aiUsedThisMonth,omitempty"`        // 本月已用 AI 次数
	AIUsageMonth           string     `json:"aiUsageMonth,omitempty"`           // 已统计月份 YYYY-MM
	Entitlements           []string   `json:"entitlements,omitempty"`           // 已开通权益列表
	Disabled               bool       `json:"disabled,omitempty"`               // 订阅/账号禁用状态
	UpdatedAt              time.Time  `json:"updatedAt,omitempty"`              // 最近更新时间
}

// RedeemCode 记录商业管理后台批量生成的套餐兑换码。
type RedeemCode struct {
	Code         string     `json:"code"`                 // 兑换码，格式 OPSD-XXXX-XXXX-XXXX
	Plan         string     `json:"plan"`                 // 目标套餐：pro / team / enterprise
	DurationDays int        `json:"durationDays"`         // 有效天数
	Note         string     `json:"note,omitempty"`       // 备注说明
	CreatedBy    string     `json:"createdBy,omitempty"`  // 创建人用户名
	CreatedAt    time.Time  `json:"createdAt"`            // 创建时间
	UsedBy       string     `json:"usedBy,omitempty"`     // 核销用户编号
	UsedByName   string     `json:"usedByName,omitempty"` // 核销用户显示名
	UsedAt       *time.Time `json:"usedAt,omitempty"`     // 核销时间
	Revoked      bool       `json:"revoked,omitempty"`    // 是否已作废
}

// IssuedLicense 记录管理员签发的企业或飞牛离线 License 元数据。
type IssuedLicense struct {
	ID           string    `json:"id"`                     // License 唯一编号
	Subject      string    `json:"subject"`                // 授权主体（公司名、团队名或邮箱）
	Plan         string    `json:"plan"`                   // 套餐等级：pro / team / enterprise
	Entitlements []string  `json:"entitlements,omitempty"` // 授予权益清单
	MaxDevices   int       `json:"maxDevices"`             // 最大设备数（0 表示不限）
	Offline      bool      `json:"offline"`                // 是否为离线 License
	IssuedAt     time.Time `json:"issuedAt"`               // 签发时间
	ExpiresAt    time.Time `json:"expiresAt"`              // 到期时间
	Revoked      bool      `json:"revoked,omitempty"`      // 是否已吊销
	Note         string    `json:"note,omitempty"`         // 备注
}

// PlanPricingConfig 记录商业管理后台可配置的套餐定价、配额、权益与官网展示文案。
type PlanPricingConfig struct {
	MaxCreateOrgs int `json:"maxCreateOrgs"` // 可创建组织上限，零表示不限
	MaxJoinOrgs   int `json:"maxJoinOrgs"`   // 可加入组织上限，零表示不限
	MaxOrgMembers int `json:"maxOrgMembers"` // 每个组织成员上限，零表示不限

	Code              string   `json:"code"`                   // 套餐标识：free / pro / team / enterprise
	Name              string   `json:"name"`                   // 套餐展示名称
	Subtitle          string   `json:"subtitle,omitempty"`     // 套餐定位副标题
	Badge             string   `json:"badge,omitempty"`        // 推荐徽标文案（如 推荐 / 团队首选）
	Highlighted       bool     `json:"highlighted,omitempty"`  // 是否在官网定价页高亮推荐
	Purchasable       bool     `json:"purchasable"`            // 是否允许用户在线通过易支付购买
	ContactSales      bool     `json:"contactSales,omitempty"` // 是否以“联系商务/离线授权”为主引导
	MonthlyPriceCents  int      `json:"monthlyPriceCents"`            // 月付价格（单位：分，0 表示免费或按需议价）
	YearlyPriceCents   int      `json:"yearlyPriceCents"`             // 年付价格（单位：分，0 表示不提供年付或按需议价）
	MonthlyEnergyPrice int64    `json:"monthlyEnergyPrice,omitempty"` // 月付自定义 NodeLoc 能量价（0 表示按人民币价与汇率/折扣自动折算）
	YearlyEnergyPrice  int64    `json:"yearlyEnergyPrice,omitempty"`  // 年付自定义 NodeLoc 能量价（0 表示按人民币价与汇率/折扣自动折算）
	MaxServers         int      `json:"maxServers"`                   // 服务器上限（0 表示不限）
	MaxDevices        int      `json:"maxDevices"`             // 设备上限（0 表示不限）
	AIQuotaMonthly    int      `json:"aiQuotaMonthly"`         // 每月 AI 额度（0 表示不限）
	Entitlements      []string `json:"entitlements,omitempty"` // 权益代码清单
	Features          []string `json:"features,omitempty"`     // 官网定价页展示的特性清单
	SortOrder         int      `json:"sortOrder,omitempty"`    // 排序权重
}

// EpayConfig 保存商业管理后台配置的易支付（彩虹易支付协议）商户参数，商户密钥密文存储不返回给前端。
type EpayConfig struct {
	Enabled      bool     `json:"enabled"`                // 是否开启在线支付
	GatewayURL   string   `json:"gatewayUrl,omitempty"`   // 易支付网关根地址（如 https://pay.example.com）
	PID          string   `json:"pid,omitempty"`          // 商户 ID（pid）
	Secret       string   `json:"secret,omitempty"`       // AES-GCM 加密后的商户密钥（key），不返回给前端
	HasSecret    bool     `json:"hasSecret,omitempty"`    // 是否已保存商户密钥，仅用于接口展示
	NotifyBase   string   `json:"notifyBase,omitempty"`   // 异步/同步回调公网根地址（如 https://opsdeck.example.com）
	EnabledTypes []string `json:"enabledTypes,omitempty"` // 启用的支付方式：alipay / wxpay / qqpay
}

// NodeLocPayConfig 保存商业管理后台配置的 NodeLoc 能量星球支付参数，密钥与私钥均密文存储不返回给前端。
type NodeLocPayConfig struct {
	Enabled           bool   `json:"enabled"`                     // 是否开启 NodeLoc 能量支付
	BaseURL           string `json:"baseUrl,omitempty"`           // 站点根地址（默认 https://www.nodeloc.com）
	EndpointMode      string `json:"endpointMode,omitempty"`      // 下单模式：create（推荐）/ submit（兼容 submit.php）
	SignType          string `json:"signType,omitempty"`          // 签名方式：RSA（推荐 V2）/ MD5（兼容旧版）
	PID               string `json:"pid,omitempty"`               // 商户 ID（pid）
	Secret            string `json:"secret,omitempty"`            // AES-GCM 加密后的 MD5 商户密钥，不返回给前端
	HasSecret         bool   `json:"hasSecret,omitempty"`         // 是否已保存 MD5 商户密钥，仅用于接口展示
	PrivateKey        string `json:"privateKey,omitempty"`        // AES-GCM 加密后的 RSA 商户私钥 PEM，不返回给前端
	HasPrivateKey     bool   `json:"hasPrivateKey,omitempty"`     // 是否已保存 RSA 商户私钥，仅用于接口展示
	PlatformPublicKey string `json:"platformPublicKey,omitempty"` // RSA 平台公钥 PEM，用于验签应答与回调
	NotifyBase        string `json:"notifyBase,omitempty"`        // 异步/同步回调公网 HTTPS 根地址
	AppCurrency       string `json:"appCurrency,omitempty"`       // NodeLoc 应用币种：CNY（默认）/ ENERGY
	ExchangeRate      int64  `json:"exchangeRate,omitempty"`      // 汇率：1 元人民币对应的能量数量（默认 10）
	DiscountPercent   int    `json:"discountPercent,omitempty"`   // 能量支付默认折扣百分比（1~100，默认 100 无折扣）
	UnitLabel         string `json:"unitLabel,omitempty"`         // 能量单位展示名称（默认“能量”）
}

// PaymentOrder 记录用户通过易支付或 NodeLoc 能量支付购买或续费套餐的订单流水。
type PaymentOrder struct {
	OrderNo       string     `json:"orderNo"`                 // 商户订单号（out_trade_no）
	TradeNo       string     `json:"tradeNo,omitempty"`       // 平台交易号（trade_no）
	Provider      string     `json:"provider,omitempty"`      // 支付渠道：epay（默认）/ nodeloc
	Currency      string     `json:"currency,omitempty"`      // 记账单位：CNY（默认）/ NL_ENERGY
	EnergyAmount  int64      `json:"energyAmount,omitempty"`  // NodeLoc 能量订单对应的能量数量快照
	UnitLabel     string     `json:"unitLabel,omitempty"`     // NodeLoc 能量单位名称快照
	ValueCents    int        `json:"valueCents,omitempty"`    // 用于跨币种套餐升级折算的人民币等值（分）
	UserID        string     `json:"userId"`                  // 下单用户编号
	Username      string     `json:"username,omitempty"`      // 下单用户名快照
	Email         string     `json:"email,omitempty"`         // 下单邮箱快照
	Plan          string     `json:"plan"`                    // 购买套餐：pro / team / enterprise
	PlanName      string     `json:"planName,omitempty"`      // 套餐名称快照
	BillingCycle  string     `json:"billingCycle"`            // 计费周期：monthly / yearly
	DurationDays  int        `json:"durationDays"`            // 折算有效天数（月付 30 天 / 年付 365 天）
	AmountCents   int        `json:"amountCents"`             // 实际提交给网关的 money 金额（单位：分）
	PayType       string     `json:"payType"`                 // 支付方式：alipay / wxpay / qqpay / nodeloc
	Status        string     `json:"status"`                  // 订单状态：pending / paid / closed / failed / refunded
	CreatedAt     time.Time  `json:"createdAt"`               // 创建时间
	PaidAt        *time.Time `json:"paidAt,omitempty"`        // 支付到账时间
	LastCheckedAt *time.Time `json:"lastCheckedAt,omitempty"` // 最近一次主动查单时间
}

// InstalledLicense 保存本机引擎或企业离线自托管实例当前激活的 Ed25519 授权令牌。
type InstalledLicense struct {
	Token       string    `json:"token"`               // 完整 OPS1.<payload>.<sig> 授权令牌
	PublicKey   string    `json:"publicKey,omitempty"` // 验签所用 Ed25519 公钥 PEM
	Source      string    `json:"source,omitempty"`    // 授权来源：cloud / offline
	InstalledAt time.Time `json:"installedAt"`         // 激活时间
	UpdatedAt   time.Time `json:"updatedAt,omitempty"` // 最近刷新时间
}
type Site struct {
	ContainerID string   `json:"containerId,omitempty"` // 网站配置来源容器的完整编号；旧发现快照没有该字段
	Source      string   `json:"source,omitempty"`      // 站点发现来源：host-nginx、docker-nginx、1panel、bt、manual
	ConfigFile  string   `json:"configFile,omitempty"`  // 来源配置文件路径
	TrustStatus string   `json:"trustStatus,omitempty"` // 安全信任状态：trusted、unverified、blocked
	Note        string   `json:"note"`                  // OpsDeck 中维护的网站备注，不修改远端网站配置
	ID          string   `json:"id"`                    // 资源唯一编号；服务器、账号、安装包和任务使用随机编号
	Name        string   `json:"name"`                  // 资源显示名称
	Domains     []string `json:"domains"`               // 从网站配置读取的绑定域名列表
	Path        string   `json:"path"`                  // 目标服务器上的逻辑路径
	RealPath    string   `json:"realPath"`              // 解析软链接后的真实内容目录
	AllowedRoot string   `json:"allowedRoot"`           // 允许发布的网站目录范围，禁止更新网站根目录和范围外目录
	Link        bool     `json:"link"`                  // 逻辑目录是否经过软链接
	LinkTarget  string   `json:"linkTarget"`            // 软链接记录的原始目标路径
	Primary     string   `json:"primary"`               // 同组主目录网站名称；没有主目录时标记为外部目录
	Shared      []string `json:"shared"`                // 共用同一真实内容目录的全部网站名称
	Valid       bool     `json:"valid"`                 // 目录是否存在且处于可发布范围
	Problem     string   `json:"problem"`               // 目录异常的具体原因
}
type DirectoryMount struct {
	Source     string `json:"source"`     // 宿主机上的持久目录绝对路径
	Target     string `json:"target"`     // 容器内的目录绝对路径
	ReadOnly   bool   `json:"readOnly"`   // 是否以只读方式挂载
	Initialize bool   `json:"initialize"` // 是否允许创建宿主目录并按需修复目录本身的属主及写入权限，不递归修改文件
}
type ContainerMount struct {
	Source   string `json:"source"`   // 现有挂载的宿主路径或卷名
	Target   string `json:"target"`   // 现有挂载的容器路径
	Type     string `json:"type"`     // Docker 挂载类型
	ReadOnly bool   `json:"readOnly"` // 现有挂载是否只读
}
type Container struct {
	BuildSource       string           `json:"buildSource"`       // 经过校验的原始 Dockerfile 或 auto.sh 绝对路径
	BuildSourceKind   string           `json:"buildSourceKind"`   // 构建来源类型：dockerfile 独立配方、script 已识别的脚本模板
	BuildSourceSHA256 string           `json:"buildSourceSHA256"` // 发现时构建来源的内容校验值，防止排队期间被替换
	Mounts            []ContainerMount `json:"mounts"`            // 只读发现的实际挂载列表
	ID                string           `json:"id"`                // 资源唯一编号；服务器、账号、安装包和任务使用随机编号
	Name              string           `json:"name"`              // 资源显示名称
	Image             string           `json:"image"`             // 当前容器使用的镜像引用
	State             string           `json:"state"`             // Docker 容器运行状态
	Health            string           `json:"health"`            // 已有 Docker 健康检查状态，未配置时为空
	ComposeFile       string           `json:"composeFile"`       // 唯一且实际存在的 Compose 配置路径
	Project           string           `json:"project"`           // 所属 Compose 项目名称
	Service           string           `json:"service"`           // 所属 Compose 服务名称
	JarPath           string           `json:"jarPath"`           // 与容器绑定的 JAR 路径
	Dockerfile        string           `json:"dockerfile"`        // 已识别的构建配方路径
	DeployMode        string           `json:"deployMode"`        // 发布方式：compose 使用已有配方，runtime 保留当前容器配置
	ImageJarPath      string           `json:"imageJarPath"`      // 从容器启动参数识别的镜像内 JAR 完整路径
	Deployable        bool             `json:"deployable"`        // 是否具备自动重建镜像的完整资料
	Reason            string           `json:"reason"`            // 识别失败或备份目录推荐的说明
	LogDirs           []string         `json:"logDirs"`           // 容器日志挂载对应的宿主机目录列表
}
type BackupCandidate struct {
	Path   string `json:"path"`   // 目标服务器上的逻辑路径
	Free   int64  `json:"free"`   // 备份候选磁盘剩余字节数
	Reason string `json:"reason"` // 识别失败或备份目录推荐的说明
}
type ServerResources struct {
	CPUCores        int   `json:"cpuCores"`        // 主机逻辑 CPU 核数
	MemoryTotal     int64 `json:"memoryTotal"`     // 物理内存总字节数
	MemoryAvailable int64 `json:"memoryAvailable"` // 采集时可用内存字节数
}

type ServerEnvironment struct {
	OS                   string   `json:"os"`                             // 操作系统名称
	OSId                 string   `json:"osId,omitempty"`                 // /etc/os-release 中的 ID（小写）
	OSVersionId          string   `json:"osVersionId,omitempty"`          // /etc/os-release 中的 VERSION_ID
	OSLike               string   `json:"osLike,omitempty"`               // /etc/os-release 中的 ID_LIKE（小写）
	Arch                 string   `json:"arch"`                           // 主机架构
	PackageManager       string   `json:"packageManager,omitempty"`       // 包管理器：apt、dnf、yum、apk、zypper
	HasCurl              bool     `json:"hasCurl,omitempty"`              // 是否已安装 curl
	HasWget              bool     `json:"hasWget,omitempty"`              // 是否已安装 wget
	User                 string   `json:"user"`                           // 当前登录用户名
	IsRoot               bool     `json:"isRoot"`                         // 是否为 root 用户
	CanSudo              bool     `json:"canSudo"`                        // 是否支持免密 sudo
	InDockerGroup        bool     `json:"inDockerGroup,omitempty"`        // 当前用户是否属于 docker 组
	DockerAvailable      bool     `json:"dockerAvailable"`                // Docker 服务是否可用
	DockerStatus         string   `json:"dockerStatus,omitempty"`         // Docker 四态：ready、stopped、no_permission、missing
	DockerBinary         string   `json:"dockerBinary,omitempty"`         // Docker 可执行文件路径
	DockerVersion        string   `json:"dockerVersion"`                  // Docker 版本号
	ComposeAvailable     bool     `json:"composeAvailable"`               // Docker Compose 是否可用
	WebServers           []string `json:"webServers"`                     // 已探测的宿主机 Web 服务列表
	ContainerWebDetected bool     `json:"containerWebDetected,omitempty"` // 是否检测到容器内 Web 服务
	Port80InUse          bool     `json:"port80InUse,omitempty"`          // 80 端口是否正在监听
	Port443InUse         bool     `json:"port443InUse,omitempty"`         // 443 端口是否正在监听
	DiskRootFree         int64    `json:"diskRootFree,omitempty"`         // 根分区可用字节数
	DiskDockerFree       int64    `json:"diskDockerFree,omitempty"`       // /var/lib/docker 所在分区可用字节数
	SystemdAvailable     bool     `json:"systemdAvailable"`               // systemd 是否可用
	Panels               []string `json:"panels"`                         // 已识别的运维面板或系统特征
	Region               string   `json:"region,omitempty"`               // 网络地域推断：cn、global、unknown
	RecommendedMirror    string   `json:"recommendedMirror,omitempty"`    // 默认推荐镜像源：aliyun、tuna、official
	RegionReason         string   `json:"regionReason,omitempty"`         // 地域与镜像源推荐依据说明
}

type Discovery struct {
	RecommendedJarConcurrency int `json:"recommendedJarConcurrency"` // 按本次采集资源估算的保守 JAR 并发数

	Resources   *ServerResources   `json:"resources,omitempty"`   // 只读采集的主机资源，用于推荐并发
	Environment *ServerEnvironment `json:"environment,omitempty"` // 只读探测的服务器系统与运行环境信息

	Sites      []Site              `json:"sites"`      // 发现的网站列表
	Containers []Container         `json:"containers"` // 发现的容器列表
	Images     []map[string]string `json:"images"`     // 本地镜像的仓库、标签、编号及体积
	Backups    []BackupCandidate   `json:"backups"`    // 按优先顺序排列的备份目录候选
	Warnings   []string            `json:"warnings"`   // 资源发现期间的异常与不支持项
	At         time.Time           `json:"at"`         // 事件或发现完成时间
}
type Artifact struct {
	WorkspaceID string `json:"workspaceId,omitempty"` // 资源所属工作区

	ProtectedReason string    `json:"protectedReason,omitempty"` // 列表展示的使用中保护原因，不作为持久状态
	UploadDirs      []string  `json:"uploadDirs,omitempty"`      // 从 JAR 配置识别的上传目录候选，仍需核对运行时覆盖配置
	ID              string    `json:"id"`                        // 资源唯一编号；服务器、账号、安装包和任务使用随机编号
	Name            string    `json:"name"`                      // 资源显示名称
	Kind            string    `json:"kind"`                      // 资源或任务类型：site 前端、jar 后端、rollback 恢复
	Size            int64     `json:"size"`                      // 压缩包原始文件大小，单位字节
	Expanded        int64     `json:"expanded"`                  // 经过实际解压校验的内容大小，单位字节
	SHA256          string    `json:"sha256"`                    // 安装包完整内容的 SHA-256 校验值
	Root            string    `json:"root"`                      // 前端包的内容根目录，空值或 dist
	Created         time.Time `json:"created"`                   // 记录创建时间
}
type Event struct {
	At      time.Time `json:"at"`      // 事件或发现完成时间
	Message string    `json:"message"` // 中文步骤日志或错误说明
}
type ScheduledReleasePlan struct {
	ServerDigest    string         `json:"serverDigest"`              // 服务器配置摘要，执行前校验，不包含认证原文
	Site            *Site          `json:"site,omitempty"`            // 已确认的网站范围
	Container       *Container     `json:"container,omitempty"`       // 已确认的容器范围
	Compose         map[string]any `json:"compose,omitempty"`         // 已确认的 Compose 发布参数
	RemoteScheduled bool           `json:"remoteScheduled,omitempty"` // 是否已预置到目标服务器离线定时执行
	RemoteScheduler string         `json:"remoteScheduler,omitempty"` // 目标服务器调度器类型：systemd / at / cron
	RemoteDir       string         `json:"remoteDir,omitempty"`       // 目标服务器上的受保护任务/备份目录
	RemoteUnit      string         `json:"remoteUnit,omitempty"`      // systemd unit 名、at job 编号或 cron 标记
	RemoteSyncedAt  *time.Time     `json:"remoteSyncedAt,omitempty"`  // 最近一次成功同步远端状态的时间
	RemoteSyncError string         `json:"remoteSyncError,omitempty"` // 最近一次远端同步失败原因
}
type Task struct {
	WorkspaceID   string `json:"workspaceId,omitempty"`   // 资源所属工作区
	LocalReported bool   `json:"localReported,omitempty"` // 由服务端标记的本机回传记录，禁止覆盖服务端原生任务

	RequestDigest string                `json:"requestDigest,omitempty"` // 独立 SQL 任务的原始请求摘要，用于重试去重，不含脚本或凭据原文
	LogSummary    *TaskLogSummary       `json:"logSummary,omitempty"`    // 完成任务的日志摘要，完整日志保存在独立审计文件中
	ScheduledFor  *time.Time            `json:"scheduledFor,omitempty"`  // 计划发布时间，使用带时区的绝对时间
	ReleasePlan   *ScheduledReleasePlan `json:"releasePlan,omitempty"`   // 服务端持久化的执行范围

	JarPath string     `json:"jarPath,omitempty"` // 经发现核对的 JAR 真实路径，用于同文件互斥
	Started *time.Time `json:"started,omitempty"` // 实际获得执行名额的时间，排队期间为空

	QueuePosition   int               `json:"queuePosition,omitempty"`   // 当前服务器发布队列中的位置，从一开始；仅查询时计算
	QueueBlocked    bool              `json:"queueBlocked,omitempty"`    // 存在与当前任务冲突的待核对中断任务；仅查询时计算
	Transfer        *TransferProgress `json:"transfer,omitempty"`        // 安装包到目标服务器的真实传输统计
	DirectoryMounts []DirectoryMount  `json:"directoryMounts,omitempty"` // 创建任务时保存的服务映射快照
	UploadDir       string            `json:"uploadDir,omitempty"`       // 发布者确认的运行时上传目录
	ID              string            `json:"id"`                        // 资源唯一编号；服务器、账号、安装包和任务使用随机编号
	ServerID        string            `json:"serverId"`                  // 任务所属服务器编号
	ServerName      string            `json:"serverName"`                // 任务创建时的服务器名称快照
	Kind            string            `json:"kind"`                      // 任务类型：site 前端、jar 后端、rollback 恢复、script 脚本、compose 批量发布、container 容器操作、cleanup 资源清理、env_install 环境安装、database 独立数据库定时发布
	Target          string            `json:"target"`                    // 网站编号、容器名称、远程脚本路径或 Compose 配置路径
	TargetName      string            `json:"targetName"`                // 任务目标的显示名称快照
	SiteNote        string            `json:"siteNote,omitempty"`        // 网站当前备注；查询任务时按服务器和网站编号补充，不改写历史名称
	ArtifactID      string            `json:"artifactId"`                // 此次发布使用的已验证安装包编号
	ReuseTaskID     string            `json:"reuseTaskId,omitempty"`     // 用户明确选择复用远端包时的来源任务编号，空值表示重新传输
	BackupPath      string            `json:"backupPath"`                // 此次任务在远端的实际备份或恢复审计目录
	BackupDeletedAt *time.Time        `json:"backupDeletedAt,omitempty"` // 备份文件实际删除或确认缺失的时间，保留发布历史
	OriginalTask    string            `json:"originalTask,omitempty"`    // 恢复操作对应的原发布任务编号
	Status          string            `json:"status"`                    // 任务状态，包括排队、执行、成功、失败、恢复和待核对
	Actor           string            `json:"actor"`                     // 发起操作的登录账号用户名
	ActorID         string            `json:"actorId,omitempty"`         // 发起账号的固定编号，用于个人通知归属，不随用户名变化
	ActorName       string            `json:"actorName,omitempty"`       // 操作人的姓名或用户名显示快照，查询时优先补充现有账号姓名
	Created         time.Time         `json:"created"`                   // 记录创建时间
	Finished        *time.Time        `json:"finished,omitempty"`        // 任务确认结束时间；尚未结束时为空
	Events          []Event           `json:"events"`                    // 按时间排列的任务步骤日志
	Database        *ReleaseDatabase  `json:"database,omitempty"`        // 联动或独立发布的数据库变更；记录只整体替换，不就地修改
}

// TaskLogSummary 让列表与通知无需载入历史任务的全部日志。
type TaskLogSummary struct {
	status          string     // 摘要对应的状态，状态未变化且日志未追加时直接复用
	Preview         []Event    `json:"-"`                         // 列表所需阶段与最近错误，最多保留有限的语义日志
	Last            Event      `json:"last"`                      // 最近一条日志，保留历史耗时与结果提示
	Started         *time.Time `json:"started,omitempty"`         // 旧版日志中记录的实际开始时间
	Notice          string     `json:"notice"`                    // 根据当前任务状态生成的通知摘要
	LegacyCancelled bool       `json:"legacyCancelled,omitempty"` // 旧版批量发布中实际未执行的任务
}
type ArtifactPolicy struct {
	GroupBy     string     `json:"groupBy"`               // 分组方式：filename 按类型和文件名，kind 仅按类型
	Enabled     bool       `json:"enabled"`               // 是否启用安装包自动清理，默认关闭
	KeepCount   int        `json:"keepCount"`             // 每个保留分组保留的最新份数
	LastAttempt *time.Time `json:"lastAttempt,omitempty"` // 最近执行保留策略的时间
	LastSuccess *time.Time `json:"lastSuccess,omitempty"` // 最近清理成功时间
	LastDeleted int        `json:"lastDeleted"`           // 最近一次清理删除的记录数
	LastError   string     `json:"lastError,omitempty"`   // 最近清理失败原因
}
type BackupPolicy struct {
	Enabled       bool       `json:"enabled"`               // 是否启用定期清理，默认关闭
	IntervalHours int        `json:"intervalHours"`         // 两次自动清理之间的小时数
	KeepCount     int        `json:"keepCount"`             // 每个发布目标至少保留的最新备份份数
	NextRunAt     *time.Time `json:"nextRunAt,omitempty"`   // 下次自动清理计划时间，保存策略后重新计时
	LastAttempt   *time.Time `json:"lastAttempt,omitempty"` // 最近一次自动或手动清理尝试时间
	LastSuccess   *time.Time `json:"lastSuccess,omitempty"` // 最近一次清理成功时间
	LastError     string     `json:"lastError,omitempty"`   // 最近一次清理失败原因，不包含认证资料
}
type State struct {
	WorkspaceArtifactPolicies map[string]ArtifactPolicy   `json:"workspaceArtifactPolicies,omitempty"` // 云端各工作区独立的安装包保留策略
	Databases                 []DatabaseConnection        `json:"databases,omitempty"`                 // 数据库连接配置，密码加密保存
	AIMemories                []AIMemory                  `json:"aiMemories,omitempty"`                // 按账号隔离的候选与已确认长期记忆
	AIMemorySettings          map[string]AIMemorySettings `json:"aiMemorySettings,omitempty"`          // 按账号保存提取和召回开关
	AIImages                  map[string]AIStoredImage    `json:"aiImages,omitempty"`                  // 按账号保存聊天图片的元数据，文件单独存放
	AIConversations           []AIConversation            `json:"aiConversations,omitempty"`           // 按账号隔离的连续聊天会话，历史问答可迁入
	AIPreferences             map[string]AIPreference     `json:"aiPreferences,omitempty"`             // 按账号保存悬浮助手是否显示
	NoticeStates              map[string]NoticeState      `json:"noticeStates,omitempty"`              // 按账号编号保存通知已读和清空状态，不删除发布或 AI 历史
	AIConfig                  AIConfig                    `json:"aiConfig"`                            // 旧版全局配置，仅保留兼容存档，不作为账号调用的后备配置
	AIConfigs                 map[string]AIConfig         `json:"aiConfigs,omitempty"`                 // 按账号编号隔离的平台、默认模型和加密接口密钥
	AIConfigAccountScoped     bool                        `json:"aiConfigAccountScoped"`               // 已完成账号隔离升级，防止后续删减账号时重新分配旧全局配置
	JarDirsDefaultMigrated    bool                        `json:"jarDirsDefaultMigrated,omitempty"`    // 已完成历史服务器默认 JAR 目录迁移，新建服务器不再默认 /ldmc
	AIRecords                 []AIRecord                  `json:"aiRecords,omitempty"`                 // 持久化 AI 询问、测试、用量和估算费用
	Notifications             []NotificationChannel       `json:"notifications,omitempty"`             // 管理员配置的通知渠道，认证配置加密保存
	Scripts                   []RemoteScript              `json:"scripts"`                             // 只保存远程脚本绑定，不保存脚本正文

	RegistrationConfig  *RegistrationConfig    `json:"registrationConfig,omitempty"`  // 注册邮箱白名单与同 IP 注册上限
	RegistrationRecords map[string][]time.Time `json:"registrationRecords,omitempty"` // 各来源 IP 最近二十四小时成功创建账号的时间

	SMTPConfig       *SMTPConfig                 `json:"smtpConfig,omitempty"`       // 商业化邮件发信配置，密码密文保存
	CaptchaConfig    *CaptchaConfig              `json:"captchaConfig,omitempty"`    // 商业化人机验证配置，Secret Key 密文保存
	EpayConfig       *EpayConfig                 `json:"epayConfig,omitempty"`       // 商业化易支付配置，商户密钥密文保存
	NodeLocPayConfig *NodeLocPayConfig           `json:"nodelocPayConfig,omitempty"` // NodeLoc 能量支付配置，密钥与私钥密文保存
	PricingPlans     []PlanPricingConfig         `json:"pricingPlans,omitempty"`     // 商业后台自定义的套餐定价与权益配置
	PaymentOrders    []PaymentOrder              `json:"paymentOrders,omitempty"`    // 易支付在线购买订单流水
	InstalledLicense *InstalledLicense           `json:"installedLicense,omitempty"` // 本机/离线实例已激活并验签通过的授权令牌
	Subscriptions    map[string]UserSubscription `json:"subscriptions,omitempty"`    // 按用户编号保存的订阅套餐与权益
	RedeemCodes      []RedeemCode                `json:"redeemCodes,omitempty"`      // 商业后台生成的套餐兑换码
	IssuedLicenses   []IssuedLicense             `json:"issuedLicenses,omitempty"`   // 管理员签发的企业/离线 License 记录

	ArtifactPolicy ArtifactPolicy                         `json:"artifactPolicy"` // 安装包仓库的全局保留策略
	ServiceMounts  map[string]map[string][]DirectoryMount `json:"serviceMounts"`  // 按服务器和容器名称保存持久目录映射
	BackupPolicies map[string]BackupPolicy                `json:"backupPolicies"` // 按服务器保存清理策略及执行结果
	Discoveries    map[string]Discovery                   `json:"discoveries"`    // 按服务器保存最近成功的资源快照，重启和重新登录后仍可读取
	SiteNotes      map[string]map[string]string           `json:"siteNotes"`      // 按服务器编号和网站编号保存的本地备注
	Servers        []Server                               `json:"servers"`        // 持久化服务器配置列表，其中认证资料已加密
	Users          []User                                 `json:"users"`          // 账号列表，其中密码仅保存哈希
	Artifacts      []Artifact                             `json:"artifacts"`      // 已上传并通过校验的安装包记录
	Tasks          []Task                                 `json:"tasks"`          // 持久化发布及恢复任务记录
}

// applyBonusQuota 仅对有限套餐叠加永久配额，重复调用不会重复增加。
func applyBonusQuota(sub *UserSubscription) {
	if sub.quotaApplied {
		return
	}
	sub.BaseMaxServers, sub.BaseMaxDevices = sub.MaxServers, sub.MaxDevices
	if sub.MaxServers > 0 {
		sub.MaxServers = effectiveQuotaLimit(sub.MaxServers, sub.BonusServers)
	}
	if sub.MaxDevices > 0 {
		sub.MaxDevices = effectiveQuotaLimit(sub.MaxDevices, sub.BonusDevices)
	}
	sub.quotaApplied = true
}

// baseSubscription 将展示视图转回可持久化的基础配额，避免下次读取重复叠加。
func baseSubscription(sub UserSubscription) UserSubscription {
	if sub.quotaApplied {
		sub.MaxServers, sub.MaxDevices = sub.BaseMaxServers, sub.BaseMaxDevices
	}
	sub.BaseMaxServers, sub.BaseMaxDevices = sub.MaxServers, sub.MaxDevices
	sub.quotaApplied = false
	return sub
}

// effectiveQuotaLimit 对有限基础额度做饱和加法，避免溢出后被误判为不限额度。
func effectiveQuotaLimit(base, bonus int) int {
	if base <= 0 || bonus <= 0 {
		return base
	}
	maxInt := int(^uint(0) >> 1)
	if base > maxInt-bonus {
		return maxInt
	}
	return base + bonus
}
