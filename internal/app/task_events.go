// 作者：Lethe；创建日期：2026-11-04。
package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

const (
	taskEventDir        = "task-events"
	maxTaskEvents       = 400 // 每个任务保留的最新步骤日志条数
	completedEventCache = 32  // 已完成任务最多保留的完整日志份数
)

// 任务编号同时作为日志文件名，只接受安全字符；其他历史编号继续内嵌在 state.json 中。
var taskEventIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// eventMark 记录日志文件当前内容：与内存中前 count 条一致，且首条为 first。
type eventMark struct {
	count int
	first Event
}

func (s *Store) taskEventPath(id string) string {
	return filepath.Join(s.dir, taskEventDir, id+".jsonl")
}

func sameEvent(a, b Event) bool {
	return a.At.Equal(b.At) && a.Message == b.Message
}

// loadTaskEventsLocked 在启动时从独立日志文件恢复步骤日志；旧版内嵌在 state.json 的日志保留在内存，
// 首次保存时迁出。文件末尾因中断留下的半行会被跳过，并在下次保存时整体重写。
func (s *Store) loadTaskEventsLocked() error {
	if err := os.MkdirAll(filepath.Join(s.dir, taskEventDir), 0700); err != nil {
		return err
	}
	s.eventMarks = map[string]eventMark{}
	s.unloadedEvents = map[string]bool{}
	s.eventAccess = map[string]uint64{}
	known := map[string]bool{}
	for i := range s.state.Tasks {
		t := &s.state.Tasks[i]
		if !taskEventIDPattern.MatchString(t.ID) {
			continue
		}
		known[t.ID] = true
		if len(t.Events) > 0 {
			continue
		}
		events, clean, err := readTaskEvents(s.taskEventPath(t.ID))
		if err != nil {
			return err
		}
		if len(events) > maxTaskEvents {
			events, clean = events[len(events)-maxTaskEvents:], false
		}
		t.Events = events
		summarizeTaskLogs(t)
		if clean {
			s.eventMarks[t.ID] = newEventMark(events)
		}
		// 启动逐份读取和校验，旧历史不同时驻留；残缺文件先修复再释放。
		if taskLogsEvictable(*t) && i < len(s.state.Tasks)-completedEventCache {
			if !clean {
				if err := s.persistTaskEventsLocked(t); err != nil {
					return err
				}
			}
			s.unloadedEvents[t.ID] = true
			t.Events = nil
			delete(s.eventMarks, t.ID)
		}
	}
	// 清理不属于任何任务的日志与残留临时文件，例如保存失败后被撤销的新任务。
	entries, err := os.ReadDir(filepath.Join(s.dir, taskEventDir))
	if err != nil {
		return err
	}
	for _, entry := range entries {
		name := entry.Name()
		id, isLog := strings.CutSuffix(name, ".jsonl")
		if entry.Type().IsRegular() && ((isLog && taskEventIDPattern.MatchString(id) && !known[id]) || (strings.HasPrefix(name, "events-") && strings.HasSuffix(name, ".tmp"))) {
			if err := os.Remove(filepath.Join(s.dir, taskEventDir, name)); err != nil {
				log.Printf("清理多余任务日志文件 %s 失败：%v", name, err)
			}
		}
	}
	return nil
}

func newEventMark(events []Event) eventMark {
	mark := eventMark{count: len(events)}
	if len(events) > 0 {
		mark.first = events[0]
	}
	return mark
}

// readTaskEvents 返回日志及文件是否完整；文件不存在视为没有日志。
func readTaskEvents(path string) ([]Event, bool, error) {
	f, err := os.Open(path)
	if os.IsNotExist(err) {
		return nil, true, nil
	}
	if err != nil {
		return nil, false, err
	}
	defer f.Close()
	var events []Event
	count := 0
	clean := true
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 64<<10), 4<<20)
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var event Event
		if json.Unmarshal(line, &event) != nil {
			clean = false
			continue
		}
		// 环形保留最新日志，异常超长文件也不会在启动时整体进入内存。
		if len(events) < maxTaskEvents {
			events = append(events, event)
		} else {
			events[count%maxTaskEvents] = event
			clean = false
		}
		count++
	}
	if err := scanner.Err(); err != nil {
		return nil, false, err
	}
	if count > maxTaskEvents {
		start := count % maxTaskEvents
		events = append(append(make([]Event, 0, maxTaskEvents), events[start:]...), events[:start]...)
	}
	return events, clean, nil
}

func encodeEvents(events []Event) ([]byte, error) {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	for _, event := range events {
		if err := encoder.Encode(event); err != nil {
			return nil, err
		}
	}
	return buffer.Bytes(), nil
}

// persistTaskEventsLocked 让单个任务的日志文件与内存一致：只有新增时追加写入，
// 截断、回滚或文件状态未知时整体重写。失败时清除标记，下次保存会整体重写。
func (s *Store) persistTaskEventsLocked(t *Task) error {
	if s.unloadedEvents[t.ID] {
		return nil
	}
	mark, known := s.eventMarks[t.ID]
	if known && mark.count == len(t.Events) && (mark.count == 0 || sameEvent(mark.first, t.Events[0])) {
		if t.LogSummary == nil || t.LogSummary.status != t.Status {
			summarizeTaskLogs(t)
		}
		return nil
	}
	summarizeTaskLogs(t)
	var err error
	if known && len(t.Events) > mark.count && (mark.count == 0 || sameEvent(mark.first, t.Events[0])) {
		err = s.appendTaskEvents(t.ID, t.Events[mark.count:])
	} else {
		err = s.rewriteTaskEvents(t.ID, t.Events)
	}
	if err != nil {
		delete(s.eventMarks, t.ID)
		return err
	}
	s.eventMarks[t.ID] = newEventMark(t.Events)
	return nil
}

func (s *Store) appendTaskEvents(id string, events []Event) error {
	data, err := encodeEvents(events)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(s.taskEventPath(id), os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0600)
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	return err
}

func (s *Store) rewriteTaskEvents(id string, events []Event) error {
	data, err := encodeEvents(events)
	if err != nil {
		return err
	}
	return writeFileAtomic(filepath.Join(s.dir, taskEventDir), "events-*.tmp", s.taskEventPath(id), data)
}

// syncTaskEventsLocked 在写 state.json 之前落盘全部有变化的任务日志。
func (s *Store) syncTaskEventsLocked() error {
	for i := range s.state.Tasks {
		t := &s.state.Tasks[i]
		if !taskEventIDPattern.MatchString(t.ID) {
			continue
		}
		if err := s.persistTaskEventsLocked(t); err != nil {
			return err
		}
	}
	return nil
}

// stateForDisk 返回去掉独立存放日志后的状态副本，不修改内存中的任务记录。
func (s *Store) stateForDisk() State {
	snapshot := s.state
	snapshot.Tasks = make([]Task, len(s.state.Tasks))
	for i, t := range s.state.Tasks {
		if taskEventIDPattern.MatchString(t.ID) {
			t.Events = nil
		}
		// 状态文件继续只保存任务元数据，摘要也由独立审计日志重建。
		t.LogSummary = nil
		snapshot.Tasks[i] = t
	}
	return snapshot
}

// appendEventLocked 追加一条步骤日志，只写该任务的日志文件，不重写 state.json。
func (s *Store) appendEventLocked(t *Task, event Event) error {
	if err := s.ensureTaskEventsLocked(t); err != nil {
		return err
	}
	events := make([]Event, 0, len(t.Events)+1)
	events = append(append(events, t.Events...), event)
	if len(events) > maxTaskEvents {
		events = events[len(events)-maxTaskEvents:]
	}
	t.Events = events
	if !taskEventIDPattern.MatchString(t.ID) {
		return s.saveLocked()
	}
	return s.persistTaskEventsLocked(t)
}

func taskLogsEvictable(t Task) bool {
	return !activeStatus(t.Status) && t.Status != "scheduled" && (t.Database == nil || (t.Database.RestoreStatus != "running" && t.Database.Status != "running" && t.Database.Status != "backing_up"))
}

func summarizeTaskLogs(t *Task) {
	summary := &TaskLogSummary{Notice: taskNoticeSummary(*t), status: t.Status}
	prefixes := []string{"已轮到本任务", "已获得执行名额", "容器停止已验证", "应用就绪检查通过：", "容器启动已验证", "未配置 Docker 健康检查：", "清理完成：", "清理范围与备份引用已核对", "容器身份及状态已核对", "容器操作完成", "应用启动中：", "执行脚本：", "开始限制并发构建", "全部镜像构建完成，仅更新所选服务", "核对备份归属完成，开始恢复旧版本", "备份位置：", "开始备份旧版本", "备份完成，切换网站内容", "旧 JAR、镜像和容器配置已备份", "检查容器连续运行及已有 Docker 健康状态", "前端 index.html 已校验"}
	stages := map[string]int{}
	errors := []int{}
	for _, event := range t.Events {
		summary.Last = event
		if summary.Started == nil && (strings.HasPrefix(event.Message, "已轮到本任务") || strings.HasPrefix(event.Message, "已获得执行名额")) {
			at := event.At
			summary.Started = &at
		}
	}
	for i, event := range t.Events {
		for _, prefix := range prefixes {
			if strings.HasPrefix(event.Message, prefix) {
				stages[prefix] = i
			}
		}
		if noticeErrorPattern.MatchString(event.Message) {
			errors = append(errors, i)
			if len(errors) > 6 {
				errors = errors[1:]
			}
		}
	}
	selected := map[int]bool{len(t.Events) - 1: true}
	for _, i := range stages {
		selected[i] = true
	}
	for _, i := range errors {
		selected[i] = true
	}
	for i, event := range t.Events {
		if selected[i] {
			summary.Preview = append(summary.Preview, event)
		}
	}
	summary.LegacyCancelled = t.Kind == "jar" && t.Status == "failed" && summary.Last.Message == "前序容器未成功，已停止本次批量发布；此容器未执行发布"
	t.LogSummary = summary
}

// ensureTaskEventsLocked 在修改和详情读取前恢复完整日志，禁止用空摘要覆盖审计文件。
func (s *Store) ensureTaskEventsLocked(t *Task) error {
	if s.eventAccess == nil {
		s.eventAccess = map[string]uint64{}
	}
	if taskLogsEvictable(*t) {
		s.eventClock++
		s.eventAccess[t.ID] = s.eventClock
	}
	if !s.unloadedEvents[t.ID] {
		return nil
	}
	events, clean, err := readTaskEvents(s.taskEventPath(t.ID))
	if err != nil {
		return err
	}
	t.Events = events
	delete(s.unloadedEvents, t.ID)
	if clean {
		s.eventMarks[t.ID] = newEventMark(events)
	}
	return nil
}

// compactTaskEventsLocked 只淘汰已成功落盘的完成日志，不删除任务与远端备份引用。
func (s *Store) compactTaskEventsLocked() {
	if s.unloadedEvents == nil {
		s.unloadedEvents = map[string]bool{}
	}
	indices := make([]int, 0)
	for i, task := range s.state.Tasks {
		if !s.unloadedEvents[task.ID] && taskEventIDPattern.MatchString(task.ID) && taskLogsEvictable(task) {
			if _, saved := s.eventMarks[task.ID]; saved {
				indices = append(indices, i)
			}
		}
	}
	sort.SliceStable(indices, func(i, j int) bool {
		a, b := indices[i], indices[j]
		left, right := s.eventAccess[s.state.Tasks[a].ID], s.eventAccess[s.state.Tasks[b].ID]
		if left != right {
			return left > right
		}
		return a > b
	})
	for _, i := range indices[min(len(indices), completedEventCache):] {
		t := &s.state.Tasks[i]
		t.Events = nil
		s.unloadedEvents[t.ID] = true
		delete(s.eventMarks, t.ID)
		delete(s.eventAccess, t.ID)
	}
}
