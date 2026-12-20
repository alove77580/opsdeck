// 作者：Lethe；创建日期：2026-11-16。
interface Window {
  opsdeckNotification?: {
    // 返回真表示桌面已播放或按静音规则处理；返回假时沿用网页默认音效。
    playSound: () => Promise<boolean>
  }
}
