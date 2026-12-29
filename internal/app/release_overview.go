// 作者：Lethe；创建日期：2026-12-04。
package app

import (
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
)

type releaseOverviewDay struct {
	Date      string `json:"date"`      // 北京时间自然日
	Total     int    `json:"total"`     // 当日开始执行的发布任务数
	Succeeded int    `json:"succeeded"` // 成功且无数据库异常的发布数
	Failed    int    `json:"failed"`    // 失败或数据库部分生效的发布数
}

type releaseOverview struct {
	Total          int                  `json:"total"`          // 所选日期内的发布次数，不受最近任务条数限制
	Succeeded      int                  `json:"succeeded"`      // 成功发布次数
	Failed         int                  `json:"failed"`         // 失败发布次数
	Completed      int                  `json:"completed"`      // 成功率分母，仅包含成功与失败
	AverageSeconds *float64             `json:"averageSeconds"` // 已结束且有有效起止时间的平均执行秒数
	Running        int                  `json:"running"`        // 当前服务器正在执行的任务数
	Queued         int                  `json:"queued"`         // 当前服务器排队任务数
	Scheduled      int                  `json:"scheduled"`      // 等待计划调度的发布数
	AttentionCount int                  `json:"attentionCount"` // 所选日期内失败、中断或数据库异常任务总数
	Attention      []Task               `json:"attention"`      // 最新五条异常任务摘要
	Recent         []Task               `json:"recent"`         // 所选日期内最新八条任务摘要
	Days           []releaseOverviewDay `json:"days"`           // 完整日期序列，无任务日期补零
}

func overviewTaskFailed(t Task) bool {
	return t.Status == "failed" || t.Status == "partial" || t.Status == "rolled_back" || taskDatabaseFailed(t)
}

// 旧版没有开始字段时优先使用执行日志。仅旧即时任务可用创建时间近似开始时间。
func executionStart(t Task) time.Time {
	if t.Started != nil && !t.Started.IsZero() {
		return *t.Started
	}
	if t.LogSummary != nil && t.LogSummary.Started != nil {
		return *t.LogSummary.Started
	}
	for _, e := range t.Events {
		if strings.HasPrefix(e.Message, "已轮到本任务") || strings.HasPrefix(e.Message, "已获得执行名额") {
			return e.At
		}
	}
	if t.ScheduledFor != nil {
		return time.Time{}
	}
	if t.Status == "failed" && t.BackupPath == "" && t.Transfer == nil {
		return time.Time{}
	}
	return t.Created
}

// writeReleaseOverview 仅处理已按账号权限、服务器过滤的摘要，避免全局统计泄露其他服务器数据。
func writeReleaseOverview(w http.ResponseWriter, r *http.Request, tasks []Task) {
	days, err := strconv.Atoi(r.URL.Query().Get("days"))
	if err != nil || (days != 1 && days != 7 && days != 30) {
		fail(w, 400, "概览日期范围仅支持 1、7、30 天")
		return
	}
	now := time.Now()
	date := r.URL.Query().Get("date")
	result := releaseOverviewForDate(tasks, days, now, date)
	if date != "" {
		valid := false
		for _, day := range result.Days {
			if day.Date == date {
				valid = true
				break
			}
		}
		if !valid {
			fail(w, 400, "所选日期不在统计范围内")
			return
		}
	}
	writeConditionalJSON(w, r, result)
}

func buildReleaseOverview(tasks []Task, days int, now time.Time) releaseOverview {
	return releaseOverviewForDate(tasks, days, now, "")
}

func releaseOverviewForDate(tasks []Task, days int, now time.Time, selected string) releaseOverview {
	zone := time.FixedZone("北京时间", 8*60*60)
	local := now.In(zone)
	today := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, zone)
	start, end := today.AddDate(0, 0, 1-days), today.AddDate(0, 0, 1)
	out := releaseOverview{Attention: []Task{}, Recent: []Task{}, Days: []releaseOverviewDay{}}
	indexes := map[string]int{}
	for i := 0; i < days; i++ {
		date := start.AddDate(0, 0, i).Format("2006-01-02")
		indexes[date] = i
		out.Days = append(out.Days, releaseOverviewDay{Date: date})
	}
	var duration float64
	var timed int
	executed := make([]Task, 0, len(tasks))
	for _, task := range tasks {
		if !isReleaseTask(task) && task.Kind != "compose" && task.Kind != "rollback" {
			continue
		}
		task.Status = releaseStatus(task)
		switch task.Status {
		case "scheduled":
			out.Scheduled++
			continue
		case "queued":
			out.Queued++
			continue
		case "running", "restoring":
			out.Running++
		case "interrupted", "failed", "rolled_back", "partial", "restored", "succeeded":
		default:
			continue
		}
		at := executionStart(task)
		if at.Before(start) || !at.Before(end) || at.After(now) {
			continue
		}
		task.Started = &at
		executed = append(executed, task)
	}
	sort.SliceStable(executed, func(i, j int) bool { return executed[i].Started.After(*executed[j].Started) })
	for _, task := range executed {
		date := task.Started.In(zone).Format("2006-01-02")
		day := &out.Days[indexes[date]]
		day.Total++
		out.Total++
		failed := overviewTaskFailed(task)
		unknown := task.Database != nil && task.Database.NeedsReview
		if selected == "" || date == selected {
			if len(out.Recent) < 8 {
				out.Recent = append(out.Recent, task)
			}
			if failed || task.Status == "interrupted" || unknown {
				out.AttentionCount++
				if len(out.Attention) < 5 {
					out.Attention = append(out.Attention, task)
				}
			}
		}
		switch task.Status {
		case "succeeded", "restored", "failed", "partial", "rolled_back":
			if unknown {
				continue
			}
			out.Completed++
			if failed {
				out.Failed++
				day.Failed++
			} else {
				out.Succeeded++
				day.Succeeded++
			}
			if task.Finished != nil && !task.Finished.After(now) {
				if seconds := task.Finished.Sub(*task.Started).Seconds(); seconds >= 0 {
					duration += seconds
					timed++
				}
			}
		}
	}
	if timed > 0 {
		average := duration / float64(timed)
		out.AverageSeconds = &average
	}
	return out
}
