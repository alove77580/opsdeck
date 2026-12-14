// 作者：Lethe；创建日期：2026-10-21。
package app

import (
	"math"
	"time"
)

// transferSpeed 对时钟回拨、零时长和异常速度统一返回可序列化的零值。
func transferSpeed(bytes int64, elapsed float64) float64 {
	if elapsed <= 0 {
		return 0
	}
	speed := float64(bytes) / elapsed
	if speed < 0 || math.IsNaN(speed) || math.IsInf(speed, 0) {
		return 0
	}
	return speed
}

type TransferProgress struct {
	Sent           int64     `json:"sent"`           // 远端已确认写入的字节数
	Total          int64     `json:"total"`          // 此次安装包的总字节数
	BytesPerSecond float64   `json:"bytesPerSecond"` // 最近一次采样区间的传输速度
	Started        time.Time `json:"started"`        // 开始传输时间
	Updated        time.Time `json:"updated"`        // 最近一次远端写入确认时间
	Complete       bool      `json:"complete"`       // 文件已完整传输并成功关闭，仍需远端校验
}

// transferProgress 在内存中发布不可变快照，避免每个传输采样都重写整个历史文件。
// 任务结束时由 finish 一起保存，其他持久化操作也可保存当时的快照。
func (a *App) transferProgress(id string, progress TransferProgress) {
	if math.IsNaN(progress.BytesPerSecond) || math.IsInf(progress.BytesPerSecond, 0) || progress.BytesPerSecond < 0 {
		progress.BytesPerSecond = 0
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	for i := range a.store.state.Tasks {
		if t := &a.store.state.Tasks[i]; t.ID == id && t.Status == "running" {
			t.Transfer = &progress
			return
		}
	}
}
