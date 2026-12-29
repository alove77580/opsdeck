// 作者：Lethe；创建日期：2026-12-12。
package app

import (
	"reflect"
	"testing"
	"time"
)

func TestCleanupCandidatesBoundaries(t *testing.T) {
	entry := func(id, target, kind string, age int) backupEntry {
		return backupEntry{TaskID: id, Target: target, Kind: kind, Status: "succeeded", Exists: true, Created: time.Unix(int64(age), 0)}
	}
	newest, oldest := entry("b", "one", "site", 2), entry("a", "one", "site", 1)
	protected := newest
	protected.Protected = "容器引用"
	missing := newest
	missing.Exists = false
	problem := newest
	problem.Problem = "路径异常"
	active := newest
	active.Status = "running"
	queued := newest
	queued.Status = "queued"
	for _, tc := range []struct {
		name    string
		entries []backupEntry
		keep    int
		want    []string
	}{
		{"空列表", nil, 1, []string{}},
		{"保留全部", []backupEntry{oldest, newest}, 2, []string{}},
		{"保留最新", []backupEntry{oldest, newest}, 1, []string{"a"}},
		{"零保留", []backupEntry{oldest, newest}, 0, []string{"b", "a"}},
		{"保护仍计入保留数", []backupEntry{oldest, protected}, 1, []string{"a"}},
		{"零保留仍保护", []backupEntry{oldest, protected}, 0, []string{"a"}},
		{"异常缺失运行中不计数", []backupEntry{missing, problem, active, queued, oldest}, 1, []string{}},
		{"目标独立计数", []backupEntry{newest, entry("c", "two", "site", 3), oldest}, 1, []string{"a"}},
		{"类型独立计数", []backupEntry{newest, entry("c", "one", "jar", 3), oldest}, 1, []string{"a"}},
		{"同时间按编号倒序", []backupEntry{entry("a", "one", "site", 1), entry("b", "one", "site", 1)}, 1, []string{"a"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			before := append([]backupEntry{}, tc.entries...)
			ids := []string{}
			for _, e := range cleanupCandidates(tc.entries, tc.keep) {
				ids = append(ids, e.TaskID)
			}
			if !reflect.DeepEqual(ids, tc.want) {
				t.Fatalf("候选错误：%v，预期 %v", ids, tc.want)
			}
			if len(tc.entries) > 0 && !reflect.DeepEqual(before, tc.entries) {
				t.Fatal("修改了输入顺序")
			}
		})
	}
}
