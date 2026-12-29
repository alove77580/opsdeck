// 作者：Lethe；创建日期：2026-12-01。
export interface PluginManifest {
  /** 永久唯一的插件编号，例如 cn.opsdeck.ai-usage。 */
  id: string;
  /** 插件中文名称。 */
  name: string;
  /** 插件介绍。 */
  description: string;
  /** 插件作者。 */
  author: string;
  /** 插件独立的三段数字版本，发布后禁止覆盖。 */
  version: string;
  /** 当前宿主接口版本。 */
  apiVersion: 1;
  /** 桌面端最低版本及不包含的最高版本。 */
  engines: { min: string; maxExclusive: string };
  /** 支持的系统。 */
  platforms: ('win32' | 'darwin' | 'linux')[];
  /** 支持的处理器架构。 */
  architectures: ('x64' | 'arm64')[];
  /** 编译完成的 CJS 后台入口，相对于插件根目录。 */
  entry: string;
  /** 发布文件或目录白名单，始终自动包含 plugin.json；不得包含凭据及 node_modules。 */
  files?: string[];
  /** 本版本的中文更新说明。 */
  releaseNotes?: string;
  /** 插件数据格式版本，变化时必须实现 migrate。 */
  dataVersion: number;
  /** 请求的宿主能力；官方插件运行进程不构成恶意代码沙箱。 */
  permissions: ('windows' | 'tray' | 'settings' | 'secrets' | 'storage' | 'http' | 'notifications' | 'confirm' | 'localSystem' | 'audio')[];
  /** 窗口、页面可调用命令、托盘及设置贡献。 */
  contributes: {
    windows?: { id: string; title: string; page: string; width?: number; height?: number;
      /** 0.1.34 起创建无边框置顶浮窗，位置由宿主持久化；页面使用拖动区域。 */
      floating?: boolean;
      /** 浮窗贴近工作区边缘时收起，鼠标移入展开；Wayland 下不启用。 */
      edgeHide?: boolean; commands: string[] }[];
    commands?: { id: string; title: string }[];
    tray?: boolean;
    settings?: string;
  };
}
export interface PluginContext {
  /** 当前插件的清单。 */
  manifest: PluginManifest;
  /** 当前插件独占的数据目录，升级迁移必须限于此目录。 */
  dataDirectory: string;
  /** 是否运行在独立开发配置中。 */
  development: boolean;
  /** 注册清单内声明的命令，返回取消注册函数。 */
  commands: { register(id: string, handler: (value: unknown) => unknown | Promise<unknown>): () => void };
  /** 管理当前插件声明的窗口。 */
  windows: { open(id: string): Promise<boolean>; close(id: string): Promise<boolean>; resize(id: string, height: number): Promise<boolean> };
  /** 发布托盘和标题栏入口，传入 null 隐藏。 */
  tray: { publish(card: { title: string; detail: string; command: string; status?: string;
    /** 可选通用进度指标，最多四项；null 表示未知，过期指标显示待更新。 */
    metrics?: { label: string; shortLabel?: string; percent: number | null; resetsAt?: string | null }[] } | null): Promise<boolean> };
  /** 向插件自己的页面推送可公开状态，禁止包含密钥。 */
  state: { publish(value: unknown): Promise<boolean> };
  /** 打开清单定义的设置窗口。 */
  settings: { open(): Promise<boolean> };
  /** 由宿主调用系统安全存储；密文为 base64，不允许明文降级。 */
  secrets: { available(): Promise<boolean>; encrypt(value: string): Promise<string>; decrypt(value: string): Promise<string> };
  /** 弹出宿主管理的确认对话框，只有明确确认才返回 true。 */
  confirm(value: { message: string; detail?: string }): Promise<boolean>;
  /** 显示系统通知。 */
  notifications: { show(body: string, options?: { silent?: boolean }): Promise<boolean> };
  /** 0.1.40 起播放当前插件包内的 MP3、WAV 或 OGG，最大 2 MB、30 秒；停用自动释放。 */
  audio: { play(file: string): Promise<boolean>; stop(): Promise<boolean> };
  /** 插件独立的小型 JSON 存储。 */
  storage: { get(key: string): unknown; set(key: string, value: unknown): void };
  /** 通过宿主发送 HTTPS 请求，禁止重定向，响应上限 2 MB。 */
  http: { request(value: { url: string; method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string }): Promise<{ status: number; body: string }> };
  /** 0.1.36 起支持 Windows；0.1.46 起支持 macOS。本机授权不跨插件或重启保留。 */
  localSystem: {
    /** 本地 CA 信任：Windows 当前用户 Root；0.1.46 起支持 Mac 登录钥匙串与用户信任设置。变更须确认，撤销核对插件授权记录。 */
    certificate(value: { action: 'status' | 'trust' | 'untrust'; certificate: string }): Promise<{ trusted: boolean; fingerprint: string }>;
    selectPath(value: { kind: 'directory' | 'executable' | 'certificate' | 'private-key' }): Promise<string | null>;
    /** Mac 可传独立的程序路径；配置目录可直接包含 nginx.conf，也可包含 conf/nginx.conf。 */
    authorize(value: { directory: string; executable?: string; prefix?: string }): Promise<{ directory: string; hosts: string; configDirectory?: string; executable?: string }>;
    status(): Promise<{ authorized: boolean; directory: string; elevated: boolean; administrator?: boolean; configDirectory?: string; errorLog?: string; error?: string; processes?: number[] }>;
    revoke(): Promise<boolean>;
    /** 固定实例控制命令；仅允许修改授权 conf 下的 .conf 和系统 hosts。before 为旧文件 SHA256，新建时为 null。 */
    execute(value: { action: 'test' | 'save' | 'start' | 'reload' | 'quit' | 'stop' | 'restart'; changes: { path: string; before: string | null; content: string | null }[]; restoreOf?: string }): Promise<{ ok: boolean; action?: string; output?: string; error?: string; backup?: string; recoveryRequired?: boolean; recoveryErrors?: string[]; processes?: number[] }>;
  };
  /** 0.1.33 起通过 http 权限只读访问当前桌面连接；不返回 Cookie，禁止指定外部地址或任意接口。 */
  opsdeck: {
    connection(): Promise<{ origin: string; revision: string; connected: boolean; user?: { id: string; name: string } }>;
    request(value: { revision: string; resource: 'servers' | 'containers' | 'files'; server?: string; container?: string }): Promise<{ status: number; body: string }>;
    openLog(value: { revision: string; server: string; container: string; file?: string }): Promise<string>;
    readLog(id: string): Promise<{ text: string; done: boolean; status: number; error: string }>;
    closeLog(id: string): Promise<boolean>;
    /** 取消当前插件的读取与日志流，不改变主界面的登录状态。 */
    cancel(): Promise<boolean>;
  };
  /** 订阅 resume 等宿主事件，返回取消订阅函数。 */
  events: { subscribe(name: 'resume' | 'opsdeck-changed' | 'window-closed', handler: (value: unknown) => void): () => void };
  /** 登记停止时自动释放的订阅、计时器和资源。 */
  disposables: { add(dispose: () => void | Promise<void>): void };
  /** 仅记录插件运行事件，不接收业务正文或凭据。 */
  log(): Promise<boolean>;
}
export interface PluginLifecycle {
  /** 每次启动创建全新进程，禁止依赖旧进程变量。 */
  activate(ctx: PluginContext): Promise<void>;
  /** 有未完成的外部写操作或确认时返回阻止原因，必须保护待核对状态。 */
  canDeactivate(reason: string): Promise<true | string>;
  /** 停止轮询、取消可安全取消的请求并释放资源。 */
  deactivate(reason: string): Promise<void>;
  /** 迁移和初始化完成后返回 true，失败会恢复原版本及数据。 */
  healthCheck(): Promise<boolean>;
  /** 仅迁移当前插件的数据，跨数据版本回退也必须显式处理。 */
  migrate?(ctx: PluginContext, previousDataVersion: number): Promise<void>;
}
