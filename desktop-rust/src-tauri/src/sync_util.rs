// 作者：Lethe；创建日期：2026-12-12。
// 桌面偏好与缓存锁在后台线程异常后仍可读取，避免锁毒化引起连锁退出。
use std::sync::{Mutex, MutexGuard};
pub trait MutexRecover<T> {
    fn recover_lock(&self) -> MutexGuard<'_, T>;
}
impl<T> MutexRecover<T> for Mutex<T> {
    fn recover_lock(&self) -> MutexGuard<'_, T> {
        self.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}
