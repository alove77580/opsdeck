// 作者：Lethe；创建日期：2026-10-26。
import type { DriveStep } from 'driver.js'

// 修改 description 即可调整文案；side 可设为 top、bottom、left、right。
// align 控制同侧对齐方向；视口空间不足时，驱动库会自动选择可见位置。
export const overviewSteps: DriveStep[] = [
  {
    element: '[data-tour="overview-menu"]',
    popover: { title: '发布概览', description: '当前是发布概览工作台，是你进入系统默认首页，在这里查看环境整体发布状态、异常任务', side: 'right', align: 'start' },
  },
  {
    element: '[data-tour="environment"]',
    popover: { title: '切换服务器环境', description: '在这里切换不同的服务器环境，切换后页面数据会跟随环境刷新', side: 'bottom', align: 'end' },
  },
  {
    element: '[data-tour="rediscover"]',
    popover: { title: '重新发现资源', description: '点击重新发现，平台会重新扫描该环境下服务器、网站、容器等资源', side: 'bottom', align: 'end' },
  },
  // 2026-11-04：概览改版后去掉“常用功能入口”一步，指标条可直接点击跳转。
  {
    element: '[data-tour="statistics"]',
    popover: { title: '环境概览统计', description: '按当前服务器和所选日期统计发布次数、成功率、平均耗时及异常任务；成功率仅统计成功与失败任务', side: 'bottom', align: 'center' },
  },
  {
    element: '[data-tour="attention"]',
    popover: { title: '需要处理的任务', description: '失败、中断与数据库异常集中展示；执行中和排队任务单独计数。点击任务查看日志，最近记录按创建时间排序', side: 'top', align: 'start' },
  },
  {
    element: '[data-tour="navigation"]',
    popover: { title: '探索全部功能', description: '左侧是系统全部功能菜单，你可以管理服务器、镜像、执行SSH命令、查看发布记录', side: 'right', align: 'center' },
  },
]

// 新增服务器、容器等页面：定义 serversSteps / containersSteps 数组并注册到此处，
// 在对应页面目标上添加唯一 data-tour 属性。顶部按钮会按当前页面调用同一个启动函数。
// 例如：servers: serversSteps。不要复用其他页面的目标，也不要绕过账号权限渲染按钮。
export const pageTours: Record<string, DriveStep[]> = { overview: overviewSteps }
