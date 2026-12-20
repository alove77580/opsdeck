// 作者：Lethe；创建日期：2026-12-20。
// 声明条件构建开关与官网壳虚拟模块类型，确保开源导出与商业完整版均可通过类型检查。
declare const __OPSDECK_OFFICIAL_ENABLED__: boolean

declare module 'virtual:official-shell' {
  import type { Component } from 'vue'
  const OfficialShell: Component
  export default OfficialShell
}
