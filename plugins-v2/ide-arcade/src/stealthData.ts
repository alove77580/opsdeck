// 作者：Lethe；创建日期：2026-12-30。

export interface StealthTreeNode {
  id: string;
  label: string;
  kind:
    | 'module'
    | 'folder'
    | 'package'
    | 'java-class'
    | 'java-service'
    | 'java-interface'
    | 'ts-file'
    | 'page'
    | 'frame'
    | 'autolayout'
    | 'component'
    | 'text'
    | 'vector';
  fileId?: string;
  defaultExpanded?: boolean;
  children?: StealthTreeNode[];
}

export interface StealthCodeFile {
  id: string;
  tabLabel: string;
  tabIcon: string;
  lang: 'java' | 'ts';
  breadcrumb: string[];
  code: string;
  startLine?: number;
  activeLine: number;
  foldLines: number[];
  diffLines: Record<number, 'add' | 'mod'>;
  gutterIcons?: Record<number, 'spring' | 'endpoint' | 'run'>;
  inlineHints?: Record<number, { after: string; text: string }>;
  gitBlameLine?: number;
  gitBlameText?: string;
  errors?: number;
  warnings?: number;
  encoding: string;
  eol: string;
  indent: string;
  cursorPos: string;
}

export interface StealthDesignLayer {
  id: string;
  name: string;
  kind: 'frame' | 'autolayout' | 'component' | 'text' | 'vector';
  artboard: 'mobile' | 'web' | 'tokens';
  frame: { x: number; y: number; w: number; h: number };
  layout: { direction: string; gap: string; padding: string };
  fill: string;
  stroke: string;
  radius: string;
  opacity: string;
  exportLabel: string;
}

export interface StealthLogLine {
  ts?: string;
  level: 'info' | 'ok' | 'warn' | 'err' | 'muted' | 'header' | 'spring';
  prefix?: string;
  text: string;
}

/* ==================== IntelliJ IDEA 新版界面 ==================== */

export const IDEA_TREE: StealthTreeNode[] = [
  { id: 'mod-auth', label: 'ruoyi-auth', kind: 'module' },
  {
    id: 'mod-common',
    label: 'ruoyi-common',
    kind: 'module',
    children: [
      { id: 'cm-core', label: 'ruoyi-common-core', kind: 'module' },
      { id: 'cm-redis', label: 'ruoyi-common-redis', kind: 'module' },
      { id: 'cm-mybatis', label: 'ruoyi-common-mybatis', kind: 'module' },
      { id: 'cm-satoken', label: 'ruoyi-common-satoken', kind: 'module' }
    ]
  },
  { id: 'mod-gateway', label: 'ruoyi-gateway', kind: 'module' },
  {
    id: 'mod-modules',
    label: 'ruoyi-modules',
    kind: 'module',
    defaultExpanded: true,
    children: [
      {
        id: 'mod-admin',
        label: 'ruoyi-admin',
        kind: 'module',
        defaultExpanded: true,
        children: [
          {
            id: 'admin-src',
            label: 'src',
            kind: 'folder',
            defaultExpanded: true,
            children: [
              {
                id: 'admin-main',
                label: 'main',
                kind: 'folder',
                defaultExpanded: true,
                children: [
                  {
                    id: 'admin-java',
                    label: 'java',
                    kind: 'folder',
                    defaultExpanded: true,
                    children: [
                      {
                        id: 'pkg-root',
                        label: 'org.dromara.admin',
                        kind: 'package',
                        defaultExpanded: true,
                        children: [
                          {
                            id: 'pkg-constant',
                            label: 'constant',
                            kind: 'package',
                            children: [
                              {
                                id: 'cls-admin-const',
                                label: 'AdminConstants',
                                kind: 'java-interface',
                                fileId: 'VendorUserController'
                              }
                            ]
                          },
                          {
                            id: 'pkg-controller',
                            label: 'controller',
                            kind: 'package',
                            defaultExpanded: true,
                            children: [
                              {
                                id: 'cls-commission-rule',
                                label: 'CommissionRuleController',
                                kind: 'java-class',
                                fileId: 'CommissionRuleController'
                              },
                              {
                                id: 'cls-config-meta',
                                label: 'ConfigMetaController',
                                kind: 'java-class',
                                fileId: 'CommissionRuleController'
                              },
                              {
                                id: 'cls-effective-config',
                                label: 'EffectiveConfigController',
                                kind: 'java-class',
                                fileId: 'CommissionRuleController'
                              },
                              {
                                id: 'cls-global-config',
                                label: 'GlobalConfigController',
                                kind: 'java-class',
                                fileId: 'VendorUserController'
                              },
                              {
                                id: 'cls-settlement-record',
                                label: 'SettlementRecordController',
                                kind: 'java-class',
                                fileId: 'SettlementRecordController'
                              },
                              {
                                id: 'cls-sms-log',
                                label: 'SmsLogController',
                                kind: 'java-class',
                                fileId: 'SettlementRecordController'
                              },
                              {
                                id: 'cls-subsystem-config',
                                label: 'SubsystemConfigController',
                                kind: 'java-class',
                                fileId: 'CommissionRuleController'
                              },
                              {
                                id: 'cls-vendor-config',
                                label: 'VendorConfigController',
                                kind: 'java-class',
                                fileId: 'VendorUserController'
                              },
                              {
                                id: 'cls-vendor-user',
                                label: 'VendorUserController',
                                kind: 'java-class',
                                fileId: 'VendorUserController'
                              },
                              {
                                id: 'cls-withdrawal-record',
                                label: 'WithdrawalRecordController',
                                kind: 'java-class',
                                fileId: 'SettlementRecordController'
                              }
                            ]
                          },
                          {
                            id: 'pkg-domain',
                            label: 'domain',
                            kind: 'package',
                            children: [
                              { id: 'pkg-bo', label: 'bo', kind: 'package' },
                              { id: 'pkg-vo', label: 'vo', kind: 'package' }
                            ]
                          },
                          {
                            id: 'pkg-service',
                            label: 'service.impl',
                            kind: 'package',
                            defaultExpanded: true,
                            children: [
                              {
                                id: 'cls-oss-svc',
                                label: 'SysOssServiceImpl',
                                kind: 'java-service',
                                fileId: 'SysOssServiceImpl'
                              }
                            ]
                          }
                        ]
                      }
                    ]
                  }
                ]
              }
            ]
          }
        ]
      },
      { id: 'mod-system', label: 'ruoyi-system', kind: 'module' }
    ]
  }
];

export const IDEA_FILES: Record<string, StealthCodeFile> = {
  VendorUserController: {
    id: 'VendorUserController',
    tabLabel: 'VendorUserController.java',
    tabIcon: 'java-class',
    lang: 'java',
    breadcrumb: [
      'ruoyi-admin',
      'org.dromara.admin',
      'controller',
      'VendorUserController',
      'changeStatus'
    ],
    startLine: 130,
    activeLine: 153,
    foldLines: [130, 142, 145, 150, 156, 162],
    diffLines: {
      148: 'mod',
      149: 'add',
      150: 'add',
      151: 'add',
      152: 'add',
      153: 'add'
    },
    gutterIcons: {
      138: 'endpoint',
      142: 'spring',
      160: 'endpoint',
      162: 'run'
    },
    inlineHints: {
      139: { after: '@Log(', text: 'title:' },
      153: { after: 'R.ok(', text: 'msg:' }
    },
    gitBlameLine: 139,
    gitBlameText: 'zhangwei, 4 days ago · fix(admin): 补充供应商状态变更审计与幂等锁',
    errors: 0,
    warnings: 1,
    encoding: 'UTF-8',
    eol: 'LF',
    indent: '4 spaces',
    cursorPos: '153:28',
    code: `/**
 * 更新供应商账户启停状态
 *
 * @param id     供应商用户主键
 * @param status 目标状态 (0=正常, 1=停用)
 * @return 变更结果
 */
@SaCheckPermission("admin:vendorUser:edit")
@PutMapping("/changeStatus/{id}")
@Log("供应商用户管理", businessType = BusinessType.UPDATE)
@RepeatSubmit(interval = 1500, message = "请勿重复提交状态变更请求")
@Transactional(rollbackFor = Exception.class)
public R<Void> changeStatus(@NotNull @PathVariable Long id,
                            @RequestParam("status") String status) {
    VendorUserVo current = vendorUserService.queryById(id);
    if (ObjectUtil.isNull(current)) {
        return R.fail("目标供应商账号不存在或已被删除");
    }
    String normalized = STATUS_DISABLE.equals(status) ? STATUS_DISABLE : STATUS_NORMAL;
    int rows = vendorUserService.updateAccountStatus(id, normalized, LoginHelper.getUserId());
    if (rows > 0 && STATUS_DISABLE.equals(normalized)) {
        StpUtil.logoutByTokenValue(current.getActiveToken());
    }
    return R.ok("状态已更新");
}

/**
 * 重置供应商API密钥并写入通知队列
 */
@SaCheckPermission("admin:vendorUser:resetKey")
@PostMapping("/resetSecret/{id}")
@RepeatSubmit(interval = 3000)
public R<VendorSecretVo> resetSecret(@PathVariable Long id) {
    VendorSecretVo secretVo = vendorUserService.rotateAccessSecret(id);
    eventPublisher.publishEvent(new VendorSecretRotatedEvent(id, secretVo.getVersion()));
    return R.ok(secretVo);
}`
  },
  SysOssServiceImpl: {
    id: 'SysOssServiceImpl',
    tabLabel: 'SysOssServiceImpl.java',
    tabIcon: 'java-service',
    lang: 'java',
    breadcrumb: [
      'ruoyi-system',
      'org.dromara.system',
      'service',
      'impl',
      'SysOssServiceImpl'
    ],
    startLine: 68,
    activeLine: 90,
    foldLines: [68, 74, 80, 95],
    diffLines: {
      83: 'mod',
      84: 'add',
      90: 'add'
    },
    gutterIcons: {
      73: 'spring',
      76: 'spring',
      80: 'run',
      95: 'run'
    },
    inlineHints: {
      88: { after: 'ServiceException(', text: 'message:' },
      90: { after: 'RedisUtils.setCacheObject(', text: 'key:' }
    },
    gitBlameLine: 73,
    gitBlameText: 'chenhao, 2 weeks ago · perf(oss): 预签名链接接入本地与Redis二级缓存',
    errors: 0,
    warnings: 0,
    encoding: 'UTF-8',
    eol: 'LF',
    indent: '4 spaces',
    cursorPos: '90:48',
    code: `/**
 * 对象存储服务实现类 (支持 S3 / MinIO / OSS 多桶路由)
 */
@Slf4j
@RequiredArgsConstructor
@Service
public class SysOssServiceImpl implements ISysOssService {

    private final SysOssMapper baseMapper;
    private final OssFactory ossFactory;

    @Override
    public SysOssVo getById(Long ossId) {
        String cacheKey = GlobalConstants.OSS_META_KEY + ossId;
        SysOssVo cached = RedisUtils.getCacheObject(cacheKey);
        if (ObjectUtil.isNotNull(cached)) {
            return matchingUrl(cached);
        }
        SysOssVo entity = baseMapper.selectVoById(ossId);
        if (ObjectUtil.isNull(entity)) {
            throw new ServiceException("文件元数据不存在, ossId=" + ossId);
        }
        RedisUtils.setCacheObject(cacheKey, entity, Duration.ofMinutes(30));
        return matchingUrl(entity);
    }

    @Transactional(rollbackFor = Exception.class)
    public SysOssVo upload(MultipartFile file) {
        String originalName = file.getOriginalFilename();
        if (StringUtils.isBlank(originalName)) {
            throw new ServiceException("上传文件名不能为空");
        }
        OssClient client = ossFactory.instance();
        UploadResult result = client.uploadSuffix(file, originalName);
        return buildResultEntity(originalName, client.getConfigKey(), result);
    }
}`
  },
  SettlementRecordController: {
    id: 'SettlementRecordController',
    tabLabel: 'SettlementRecordController.java',
    tabIcon: 'java-class',
    lang: 'java',
    breadcrumb: [
      'ruoyi-admin',
      'org.dromara.admin',
      'controller',
      'SettlementRecordController'
    ],
    startLine: 45,
    activeLine: 64,
    foldLines: [45, 52, 58, 70],
    diffLines: {
      60: 'add',
      61: 'add',
      62: 'mod',
      64: 'mod'
    },
    gutterIcons: {
      50: 'spring',
      57: 'endpoint',
      69: 'endpoint'
    },
    inlineHints: {
      64: { after: 'queryPageList(', text: 'bo:' },
      68: { after: '@Log(', text: 'title:' }
    },
    gitBlameLine: 68,
    gitBlameText: 'linyu, 6 days ago · feat(settlement): 导出账单增加脱敏与日期跨度校验',
    errors: 0,
    warnings: 0,
    encoding: 'UTF-8',
    eol: 'LF',
    indent: '4 spaces',
    cursorPos: '64:44',
    code: `/**
 * 结算记录与对账单导出接口
 */
@Validated
@RequiredArgsConstructor
@RestController
@RequestMapping("/admin/settlement")
public class SettlementRecordController extends BaseController {

    private final ISettlementRecordService settlementService;

    @SaCheckPermission("admin:settlement:list")
    @GetMapping("/list")
    public TableDataInfo<SettlementRecordVo> list(SettlementRecordBo bo, PageQuery pageQuery) {
        if (ObjectUtil.isNull(bo.getBeginDate()) || ObjectUtil.isNull(bo.getEndDate())) {
            LocalDate today = LocalDate.now();
            bo.setBeginDate(today.minusDays(DEFAULT_RANGE_DAYS));
            bo.setEndDate(today);
        }
        return settlementService.queryPageList(bo, pageQuery);
    }

    @SaCheckPermission("admin:settlement:export")
    @Log("结算记录导出", businessType = BusinessType.EXPORT)
    @PostMapping("/export")
    public void export(@Validated SettlementRecordBo bo, HttpServletResponse response) {
        List<SettlementRecordVo> records = settlementService.queryExportList(bo);
        ExcelUtil.exportExcel(records, "商户结算明细", SettlementRecordVo.class, response);
    }
}`
  },
  CommissionRuleController: {
    id: 'CommissionRuleController',
    tabLabel: 'CommissionRuleController.java',
    tabIcon: 'java-class',
    lang: 'java',
    breadcrumb: [
      'ruoyi-admin',
      'org.dromara.admin',
      'controller',
      'CommissionRuleController'
    ],
    startLine: 82,
    activeLine: 96,
    foldLines: [82, 89, 91, 95, 102, 107],
    diffLines: {
      94: 'mod',
      95: 'add',
      96: 'add',
      97: 'add'
    },
    gutterIcons: {
      88: 'endpoint',
      89: 'run',
      106: 'endpoint'
    },
    inlineHints: {
      86: { after: '@Log(', text: 'title:' },
      99: { after: 'toAjax(', text: 'success:' }
    },
    gitBlameLine: 86,
    gitBlameText: 'wangkai, 1 day ago · fix(commission): 阶梯费率校验上限收敛至千分之八十',
    errors: 0,
    warnings: 1,
    encoding: 'UTF-8',
    eol: 'LF',
    indent: '4 spaces',
    cursorPos: '96:34',
    code: `/**
 * 更新阶梯分润规则并刷新规则引擎快照
 */
@SaCheckPermission("admin:commission:edit")
@Log("分润规则配置", businessType = BusinessType.UPDATE)
@RepeatSubmit(interval = 2000)
@PutMapping("/rule")
public R<Void> edit(@Validated(EditGroup.class) @RequestBody CommissionRuleBo bo) {
    BigDecimal rate = bo.getFeeRate();
    if (rate.compareTo(BigDecimal.ZERO) < 0 || rate.compareTo(MAX_FEE_RATE) > 0) {
        return R.fail("分润费率必须在 0.00% 与 8.00% 之间");
    }
    boolean updated = commissionRuleService.updateAndBroadcast(bo);
    if (!updated) {
        return R.fail("规则版本冲突，请刷新后重试");
    }
    metricRegistry.counter(COUNTER_RULE_REFRESH).increment();
    return toAjax(true);
}

/**
 * 试算指定商户订单在当前规则下的分润金额
 */
@SaCheckPermission("admin:commission:query")
@PostMapping("/simulate")
public R<CommissionPreviewVo> simulate(@RequestBody CommissionSimulateBo bo) {
    return R.ok(commissionRuleService.previewAmount(bo));
}`
  }
};

export const IDEA_RUN_LOGS: StealthLogLine[] = [
  {
    level: 'muted',
    text: 'C:\\jdk-21.0.5\\bin\\java.exe -XX:+UseG1GC -Xmx1024m -Dspring.profiles.active=dev -jar ruoyi-admin.jar'
  },
  {
    level: 'header',
    text: ' :: RuoYi-Vue-Plus ::   (v5.2.3-SNAPSHOT)   Spring Boot 3.3.5'
  },
  {
    ts: '14:22:08.114',
    level: 'spring',
    prefix: 'INFO 24180 --- [main]',
    text: 'o.d.a.RuoYiAdminApplication : Starting RuoYiAdminApplication using Java 21.0.5 on DEV-WIN11'
  },
  {
    ts: '14:22:08.128',
    level: 'info',
    prefix: 'INFO 24180 --- [main]',
    text: 'o.d.a.RuoYiAdminApplication : The following 1 profile is active: "dev"'
  },
  {
    ts: '14:22:08.842',
    level: 'info',
    prefix: 'INFO 24180 --- [main]',
    text: 'o.d.c.m.config.MybatisPlusConfig : Loaded 14 mapper XML files from classpath*:mapper/**/*.xml'
  },
  {
    ts: '14:22:09.305',
    level: 'info',
    prefix: 'INFO 24180 --- [main]',
    text: 'c.z.h.HikariDataSource : HikariPool-1 - Starting...'
  },
  {
    ts: '14:22:09.491',
    level: 'ok',
    prefix: 'INFO 24180 --- [main]',
    text: 'c.z.h.HikariDataSource : HikariPool-1 - Start completed (jdbc:postgresql://127.0.0.1:5432/ry_admin, maxPoolSize=20)'
  },
  {
    ts: '14:22:09.903',
    level: 'info',
    prefix: 'INFO 24180 --- [main]',
    text: 'org.redisson.Version : Redisson 3.36.0 initialized (pool=16, db=0, cluster=false)'
  },
  {
    ts: '14:22:10.412',
    level: 'info',
    prefix: 'INFO 24180 --- [main]',
    text: 'c.b.m.e.s.MybatisSqlSessionFactoryBean : Registered TenantLineInnerInterceptor & PaginationInnerInterceptor'
  },
  {
    ts: '14:22:10.889',
    level: 'warn',
    prefix: 'WARN 24180 --- [main]',
    text: 'o.s.b.a.w.s.WelcomePageHandlerMapping : Dev mock signature check enabled for /admin/commission/simulate'
  },
  {
    ts: '14:22:11.124',
    level: 'info',
    prefix: 'INFO 24180 --- [main]',
    text: 'io.undertow : starting server: Undertow - 2.3.17.Final (threads: io=16, worker=128)'
  },
  {
    ts: '14:22:11.347',
    level: 'ok',
    prefix: 'INFO 24180 --- [main]',
    text: 'o.s.b.w.e.u.UndertowServletWebServer : Undertow started on port 8080 (http) with context path \'/api\''
  },
  {
    ts: '14:22:11.526',
    level: 'spring',
    prefix: 'INFO 24180 --- [main]',
    text: 'o.d.a.RuoYiAdminApplication : Started RuoYiAdminApplication in 3.412 seconds (process running for 3.984)'
  },
  {
    ts: '14:22:14.088',
    level: 'muted',
    prefix: 'INFO 24180 --- [XNIO-1 task-2]',
    text: 'o.d.a.c.VendorUserController : GET /api/admin/vendorUser/list?pageNum=1&pageSize=20 -> 200 OK (18 ms)'
  }
];

/* ==================== VS Code 界面 ==================== */

export const VSCODE_TREE: StealthTreeNode[] = [
  {
    id: 'vsc-src',
    label: 'src',
    kind: 'folder',
    defaultExpanded: true,
    children: [
      {
        id: 'vsc-gateway',
        label: 'gateway',
        kind: 'folder',
        defaultExpanded: true,
        children: [
          {
            id: 'vsc-middleware',
            label: 'middleware',
            kind: 'folder',
            defaultExpanded: true,
            children: [
              {
                id: 'ts-rate-limiter',
                label: 'RateLimiterService.ts',
                kind: 'ts-file',
                fileId: 'RateLimiterService.ts'
              },
              {
                id: 'ts-auth-mw',
                label: 'AuthMiddleware.ts',
                kind: 'ts-file',
                fileId: 'AuthMiddleware.ts'
              }
            ]
          },
          {
            id: 'vsc-clients',
            label: 'clients',
            kind: 'folder',
            defaultExpanded: true,
            children: [
              {
                id: 'ts-redis-pool',
                label: 'RedisPoolClient.ts',
                kind: 'ts-file',
                fileId: 'RedisPoolClient.ts'
              }
            ]
          },
          {
            id: 'vsc-utils',
            label: 'utils',
            kind: 'folder',
            defaultExpanded: true,
            children: [
              {
                id: 'ts-circuit-breaker',
                label: 'CircuitBreaker.ts',
                kind: 'ts-file',
                fileId: 'CircuitBreaker.ts'
              }
            ]
          }
        ]
      }
    ]
  },
  {
    id: 'vsc-tests',
    label: 'tests',
    kind: 'folder',
    children: [
      {
        id: 'ts-test-rate',
        label: 'rate-limiter.spec.ts',
        kind: 'ts-file',
        fileId: 'RateLimiterService.ts'
      }
    ]
  },
  {
    id: 'vsc-pkg',
    label: 'package.json',
    kind: 'ts-file',
    fileId: 'RateLimiterService.ts'
  },
  {
    id: 'vsc-tsconfig',
    label: 'tsconfig.json',
    kind: 'ts-file',
    fileId: 'AuthMiddleware.ts'
  }
];

export const VSCODE_FILES: Record<string, StealthCodeFile> = {
  'RateLimiterService.ts': {
    id: 'RateLimiterService.ts',
    tabLabel: 'RateLimiterService.ts',
    tabIcon: 'vsc-ts',
    lang: 'ts',
    breadcrumb: ['src', 'gateway', 'middleware', 'RateLimiterService.ts'],
    startLine: 1,
    activeLine: 27,
    foldLines: [4, 11, 19, 33],
    diffLines: {
      25: 'mod',
      26: 'add',
      27: 'add',
      28: 'add'
    },
    inlineHints: {
      27: { after: 'zAdd(key, ', text: 'entry:' }
    },
    gitBlameLine: 27,
    gitBlameText: 'You, 2 hours ago · perf: 合并滑动窗口淘汰与计数至单次 pipeline',
    errors: 0,
    warnings: 0,
    encoding: 'UTF-8',
    eol: 'LF',
    indent: 'Spaces: 2',
    cursorPos: 'Ln 27, Col 34',
    code: `import type { RedisClientType } from 'redis';
import { Logger } from '../utils/logger';

export interface RateLimitPolicy {
  windowMs: number;
  maxRequests: number;
  burstAllowance: number;
  keyPrefix: string;
}

export class RateLimiterService {
  private readonly logger = new Logger('RateLimiterService');

  constructor(
    private readonly redis: RedisClientType,
    private readonly policy: RateLimitPolicy
  ) {}

  public async evaluate(tenantId: string, routeKey: string): Promise<{ allowed: boolean; remaining: number }> {
    const now = Date.now();
    const key = \`\${this.policy.keyPrefix}:\${tenantId}:\${routeKey}\`;
    const windowStart = now - this.policy.windowMs;
    const multi = this.redis.multi();

    multi.zRemRangeByScore(key, 0, windowStart);
    multi.zCard(key);
    multi.zAdd(key, { score: now, value: \`\${now}-\${Math.random().toString(36).slice(2, 8)}\` });
    multi.pExpire(key, this.policy.windowMs + 1000);

    const results = await multi.exec();
    const count = Number(results?.[1] ?? 0);
    const limit = this.policy.maxRequests + this.policy.burstAllowance;
    if (count >= limit) {
      this.logger.warn('rate limit exceeded', { tenantId, routeKey, count, limit });
    }
    return { allowed: count < limit, remaining: Math.max(0, limit - count - 1) };
  }
}`
  },
  'AuthMiddleware.ts': {
    id: 'AuthMiddleware.ts',
    tabLabel: 'AuthMiddleware.ts',
    tabIcon: 'vsc-ts',
    lang: 'ts',
    breadcrumb: ['src', 'gateway', 'middleware', 'AuthMiddleware.ts'],
    startLine: 18,
    activeLine: 39,
    foldLines: [18, 25, 29, 33, 38],
    diffLines: {
      38: 'mod',
      39: 'add',
      40: 'add'
    },
    errors: 0,
    warnings: 1,
    encoding: 'UTF-8',
    eol: 'LF',
    indent: 'Spaces: 2',
    cursorPos: 'Ln 39, Col 22',
    code: `export interface VerifiedSession {
  userId: string;
  tenantId: string;
  scopes: string[];
  expiresAt: number;
}

export async function verifyBearerToken(
  header: string | undefined,
  jwksCache: Map<string, CryptoKey>
): Promise<VerifiedSession | null> {
  if (!header?.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice(7).trim();
  if (!token || token.split('.').length !== 3) {
    return null;
  }
  const kid = decodeHeaderKid(token);
  const key = jwksCache.get(kid);
  if (!key) {
    throw new Error(\`Missing JWKS signing key for kid=\${kid}\`);
  }
  return verifyJwtSignature(token, key);
}`
  },
  'RedisPoolClient.ts': {
    id: 'RedisPoolClient.ts',
    tabLabel: 'RedisPoolClient.ts',
    tabIcon: 'vsc-ts',
    lang: 'ts',
    breadcrumb: ['src', 'gateway', 'clients', 'RedisPoolClient.ts'],
    startLine: 12,
    activeLine: 26,
    foldLines: [12, 18, 23, 31],
    diffLines: {
      25: 'add',
      26: 'add'
    },
    errors: 0,
    warnings: 0,
    encoding: 'UTF-8',
    eol: 'LF',
    indent: 'Spaces: 2',
    cursorPos: 'Ln 26, Col 32',
    code: `export interface PoolConfig {
  url: string;
  maxConnections: number;
  connectTimeoutMs: number;
}

export class RedisPoolClient {
  private readonly sockets: string[] = [];

  constructor(private readonly config: PoolConfig) {}

  public async warmup(): Promise<number> {
    const target = Math.max(2, Math.min(this.config.maxConnections, 16));
    for (let idx = 0; idx < target; idx++) {
      this.sockets.push(\`\${this.config.url}#conn-\${idx + 1}\`);
    }
    return this.sockets.length;
  }

  public snapshot(): { active: number; timeoutMs: number } {
    return {
      active: this.sockets.length,
      timeoutMs: this.config.connectTimeoutMs
    };
  }
}`
  },
  'CircuitBreaker.ts': {
    id: 'CircuitBreaker.ts',
    tabLabel: 'CircuitBreaker.ts',
    tabIcon: 'vsc-ts',
    lang: 'ts',
    breadcrumb: ['src', 'gateway', 'utils', 'CircuitBreaker.ts'],
    startLine: 1,
    activeLine: 15,
    foldLines: [3, 13, 14, 24, 26],
    diffLines: {
      15: 'mod',
      16: 'add',
      17: 'add'
    },
    errors: 0,
    warnings: 0,
    encoding: 'UTF-8',
    eol: 'LF',
    indent: 'Spaces: 2',
    cursorPos: 'Ln 15, Col 29',
    code: `type BreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export class CircuitBreaker {
  private state: BreakerState = 'CLOSED';
  private failures = 0;
  private openedAt = 0;

  constructor(
    private readonly failureThreshold = 5,
    private readonly cooldownMs = 15000
  ) {}

  public canPass(now = Date.now()): boolean {
    if (this.state === 'OPEN') {
      if (now - this.openedAt >= this.cooldownMs) {
        this.state = 'HALF_OPEN';
        return true;
      }
      return false;
    }
    return true;
  }

  public recordFailure(now = Date.now()): void {
    this.failures += 1;
    if (this.failures >= this.failureThreshold) {
      this.state = 'OPEN';
      this.openedAt = now;
    }
  }
}`
  }
};

export const VSCODE_TERM_LOGS: StealthLogLine[] = [
  { level: 'muted', text: 'PS D:\\workspace\\edge-gateway> npm run typecheck:watch' },
  { ts: '14:20:03', level: 'info', text: 'Starting compilation in watch mode...' },
  { ts: '14:20:05', level: 'ok', text: 'Found 0 errors. Watching for file changes.' },
  { level: 'muted', text: 'PS D:\\workspace\\edge-gateway> npx vitest run tests/rate-limiter.spec.ts' },
  { level: 'info', text: 'RUN  v2.1.4 D:/workspace/edge-gateway' },
  { level: 'ok', text: ' ✓ tests/rate-limiter.spec.ts (6 tests) 42ms' },
  { level: 'ok', text: '   ✓ enforces burst allowance per tenant key (11ms)' },
  { level: 'ok', text: '   ✓ evicts expired sliding window entries atomically (8ms)' },
  { level: 'warn', text: ' ! AuthMiddleware.ts:34 unused fallback branch detected in strict lint' },
  { ts: '14:21:19', level: 'info', text: '[gateway] GET /healthz -> 200 OK (latency: 2.8ms, redisPool: 8/16)' },
  { ts: '14:21:44', level: 'ok', text: '[circuit-breaker] upstream=billing-api state=CLOSED failures=0' },
  { ts: '14:22:02', level: 'info', text: 'File change detected. Starting incremental compilation...' }
];

/* ==================== Figma（英文设计工具） ==================== */

export const FIGMA_PAGES: string[] = [
  'Cover',
  'Foundations',
  'Components',
  'Mobile v3.2',
  'Web SaaS'
];

export const FIGMA_LAYERS: StealthTreeNode[] = [
  {
    id: 'ios-home',
    label: 'iOS / Checkout Home',
    kind: 'frame',
    fileId: 'ios-home',
    defaultExpanded: true,
    children: [
      { id: 'ios-header', label: 'Status & Top Bar', kind: 'autolayout', fileId: 'ios-home' },
      { id: 'ios-balance', label: 'Revenue Summary Card', kind: 'component', fileId: 'ios-home' },
      { id: 'ios-activity', label: 'Recent Settlements', kind: 'autolayout', fileId: 'ios-home' },
      { id: 'ios-cta', label: 'Primary Action / Pay', kind: 'component', fileId: 'ios-home' }
    ]
  },
  {
    id: 'web-dashboard',
    label: 'Web SaaS / Analytics',
    kind: 'frame',
    fileId: 'web-dashboard',
    defaultExpanded: true,
    children: [
      { id: 'web-sidebar', label: 'Navigation Rail', kind: 'component', fileId: 'web-dashboard' },
      { id: 'web-kpis', label: 'KPI Strip (4 Col)', kind: 'autolayout', fileId: 'web-dashboard' },
      { id: 'web-chart', label: 'MRR Trend Chart', kind: 'vector', fileId: 'web-dashboard' }
    ]
  },
  {
    id: 'tokens-palette',
    label: 'Foundations / Tokens',
    kind: 'frame',
    fileId: 'tokens-palette',
    children: [
      { id: 'tok-colors', label: 'Brand Color Swatches', kind: 'autolayout', fileId: 'tokens-palette' },
      { id: 'tok-type', label: 'Type Scale / Inter', kind: 'text', fileId: 'tokens-palette' }
    ]
  }
];

export const FIGMA_DESIGN_MAP: Record<string, StealthDesignLayer> = {
  'ios-home': {
    id: 'ios-home',
    name: 'iOS / Checkout Home',
    kind: 'frame',
    artboard: 'mobile',
    frame: { x: 120, y: 80, w: 375, h: 812 },
    layout: { direction: 'Vertical', gap: '16 px', padding: '20 px' },
    fill: '#F7F8FA',
    stroke: '#0D99FF',
    radius: '32 px',
    opacity: '100%',
    exportLabel: 'iOS_Checkout_Home@2x.png'
  },
  'web-dashboard': {
    id: 'web-dashboard',
    name: 'Web SaaS / Analytics',
    kind: 'frame',
    artboard: 'web',
    frame: { x: 560, y: 80, w: 1280, h: 800 },
    layout: { direction: 'Horizontal', gap: '20 px', padding: '24 px' },
    fill: '#FFFFFF',
    stroke: '#E5E7EB',
    radius: '12 px',
    opacity: '100%',
    exportLabel: 'Web_Analytics_v3.png'
  },
  'tokens-palette': {
    id: 'tokens-palette',
    name: 'Foundations / Tokens',
    kind: 'frame',
    artboard: 'tokens',
    frame: { x: 1920, y: 80, w: 640, h: 520 },
    layout: { direction: 'Vertical', gap: '12 px', padding: '24 px' },
    fill: '#FFFFFF',
    stroke: '#E5E7EB',
    radius: '8 px',
    opacity: '100%',
    exportLabel: 'Tokens_Palette.svg'
  }
};

/* ==================== 即时设计（纯中文界面） ==================== */

export const JSDESIGN_PAGES: string[] = [
  '封面',
  '设计规范',
  '基础组件',
  '移动端首页',
  '数据后台'
];

export const JSDESIGN_LAYERS: StealthTreeNode[] = [
  {
    id: 'cn-mobile-home',
    label: '移动端 / 工作台首页',
    kind: 'frame',
    fileId: 'cn-mobile-home',
    defaultExpanded: true,
    children: [
      { id: 'cn-mob-nav', label: '顶部状态栏与标题', kind: 'autolayout', fileId: 'cn-mobile-home' },
      { id: 'cn-mob-kpi', label: '本月成交额卡片', kind: 'component', fileId: 'cn-mobile-home' },
      { id: 'cn-mob-todo', label: '待办审批列表', kind: 'autolayout', fileId: 'cn-mobile-home' },
      { id: 'cn-mob-tab', label: '底部导航栏', kind: 'component', fileId: 'cn-mobile-home' }
    ]
  },
  {
    id: 'cn-web-admin',
    label: '后台 / 运营数据看板',
    kind: 'frame',
    fileId: 'cn-web-admin',
    defaultExpanded: true,
    children: [
      { id: 'cn-web-side', label: '左侧导航菜单', kind: 'component', fileId: 'cn-web-admin' },
      { id: 'cn-web-cards', label: '核心指标汇总', kind: 'autolayout', fileId: 'cn-web-admin' },
      { id: 'cn-web-trend', label: '近30日趋势折线', kind: 'vector', fileId: 'cn-web-admin' }
    ]
  },
  {
    id: 'cn-tokens',
    label: '规范 / 品牌色板与组件规范',
    kind: 'frame',
    fileId: 'cn-tokens',
    children: [
      { id: 'cn-tok-color', label: '功能语义色板', kind: 'autolayout', fileId: 'cn-tokens' },
      { id: 'cn-tok-font', label: '字号层级与间距', kind: 'text', fileId: 'cn-tokens' }
    ]
  }
];

export const JSDESIGN_DESIGN_MAP: Record<string, StealthDesignLayer> = {
  'cn-mobile-home': {
    id: 'cn-mobile-home',
    name: '移动端 / 工作台首页',
    kind: 'frame',
    artboard: 'mobile',
    frame: { x: 100, y: 72, w: 375, h: 812 },
    layout: { direction: '垂直排列', gap: '16 像素', padding: '20 像素' },
    fill: '#F5F7FA',
    stroke: '#3370FF',
    radius: '28 像素',
    opacity: '100%',
    exportLabel: '移动端工作台首页_2倍图'
  },
  'cn-web-admin': {
    id: 'cn-web-admin',
    name: '后台 / 运营数据看板',
    kind: 'frame',
    artboard: 'web',
    frame: { x: 540, y: 72, w: 1280, h: 800 },
    layout: { direction: '水平排列', gap: '20 像素', padding: '24 像素' },
    fill: '#FFFFFF',
    stroke: '#E4E7ED',
    radius: '12 像素',
    opacity: '100%',
    exportLabel: '后台运营数据看板_高清'
  },
  'cn-tokens': {
    id: 'cn-tokens',
    name: '规范 / 品牌色板与组件规范',
    kind: 'frame',
    artboard: 'tokens',
    frame: { x: 1880, y: 72, w: 640, h: 520 },
    layout: { direction: '垂直排列', gap: '12 像素', padding: '24 像素' },
    fill: '#FFFFFF',
    stroke: '#E4E7ED',
    radius: '8 像素',
    opacity: '100%',
    exportLabel: '品牌色板与组件规范_矢量'
  }
};
