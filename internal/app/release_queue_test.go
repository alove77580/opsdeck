// 作者：Lethe；创建日期：2026-10-26。
package app

import (
	"testing"
	"time"
)

func TestQueuedReleaseRejectsChangedBuildSource(t *testing.T) {
	original := Container{ID: "original-container", Name: "application", State: "running", Deployable: true, JarPath: "/project/application.jar", DeployMode: "runtime", ImageJarPath: "/app/app.jar", BuildSource: "/project/auto.sh", BuildSourceKind: "script", BuildSourceSHA256: "original-recipe"}
	for _, field := range []string{"unchanged", "source", "kind", "content"} {
		t.Run(field, func(t *testing.T) {
			current := original
			switch field {
			case "source":
				current.BuildSource = "/other-project/auto.sh"
			case "kind":
				current.BuildSourceKind = "dockerfile"
			case "content":
				current.BuildSourceSHA256 = "changed-recipe"
			}
			_, result, err := revalidateQueuedTarget(nil, &original, Discovery{Containers: []Container{current}})
			if field == "unchanged" {
				if err != nil || result == nil {
					t.Fatalf("原始配方未变化时应允许发布：%v", err)
				}
			} else if err == nil || result != nil {
				t.Fatal("排队期间配方来源或内容变化时必须拒绝发布")
			}
		})
	}
}

func TestSiteAndJarReleaseRunInParallel(t *testing.T) {
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "test-password-1234")
	a, err := New(t.TempDir(), t.TempDir())
	if err != nil {
		t.Fatalf("初始化应用失败：%v", err)
	}
	defer a.Close()

	a.store.mu.Lock()
	if a.store.state.Discoveries == nil {
		a.store.state.Discoveries = map[string]Discovery{}
	}
	a.store.state.Discoveries["srv-1"] = Discovery{
		Sites: []Site{
			{ID: "pxhg", Name: "PXHG", RealPath: "/opt/1panel/sites/pxhg/index"},
			{ID: "csmh", Name: "CSMH", RealPath: "/opt/1panel/sites/csmh/index"},
			{ID: "pxhg-alias", Name: "PXHG-Alias", RealPath: "/opt/1panel/sites/pxhg/index"},
		},
	}
	a.store.state.Tasks = []Task{
		{ID: "jar-running", ServerID: "srv-1", Kind: "jar", Target: "ruoyi-school", JarPath: "/ldmc/ruoyi-school.jar", Status: "running"},
		{ID: "site-pxhg", ServerID: "srv-1", Kind: "site", Target: "pxhg", Status: "queued"},
		{ID: "site-csmh", ServerID: "srv-1", Kind: "site", Target: "csmh", Status: "queued"},
	}
	a.store.mu.Unlock()

	if err := a.waitReleaseTurn(Task{ID: "site-pxhg", ServerID: "srv-1", Kind: "site", Target: "pxhg", Status: "queued"}); err != nil {
		t.Fatalf("无数据库变更的 JAR 执行时，前端应能并行获得名额：%v", err)
	}
	if err := a.waitReleaseTurn(Task{ID: "site-csmh", ServerID: "srv-1", Kind: "site", Target: "csmh", Status: "queued"}); err != nil {
		t.Fatalf("不同真实目录的前端应能并行获得名额：%v", err)
	}

	// 共用同一真实目录的前端站点必须保持互斥，不能并行。
	a.store.mu.Lock()
	aliasTask := Task{ID: "site-pxhg-alias", ServerID: "srv-1", Kind: "site", Target: "pxhg-alias", Status: "queued"}
	a.store.state.Tasks = append(a.store.state.Tasks, aliasTask)
	a.store.mu.Unlock()

	done := make(chan error, 1)
	go func() { done <- a.waitReleaseTurn(aliasTask) }()
	select {
	case err := <-done:
		t.Fatalf("共用同一真实目录的前端不应提前获得名额：%v", err)
	case <-time.After(60 * time.Millisecond):
	}
	// 释放原站点后，共用目录站点应立即唤醒并获得名额。
	a.store.mu.Lock()
	for i := range a.store.state.Tasks {
		if a.store.state.Tasks[i].ID == "site-pxhg" {
			a.store.state.Tasks[i].Status = "succeeded"
		}
	}
	a.signalReleaseQueueLocked("srv-1")
	a.store.mu.Unlock()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("原站点完成后共用目录站点应正常获得名额：%v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("原站点完成后共用目录站点未被及时唤醒")
	}

	// 带数据库变更的 JAR 仍独占服务器，前端必须排队等待。
	a.store.mu.Lock()
	a.store.state.Tasks = []Task{
		{ID: "jar-with-db", ServerID: "srv-1", Kind: "jar", Target: "ruoyi-school", Status: "running", Database: &ReleaseDatabase{ConnectionID: "db-1"}},
		{ID: "site-after-db", ServerID: "srv-1", Kind: "site", Target: "csmh", Status: "queued"},
	}
	a.store.mu.Unlock()

	dbBlocked := make(chan error, 1)
	go func() {
		dbBlocked <- a.waitReleaseTurn(Task{ID: "site-after-db", ServerID: "srv-1", Kind: "site", Target: "csmh", Status: "queued"})
	}()
	select {
	case err := <-dbBlocked:
		t.Fatalf("带数据库变更的 JAR 执行中时，前端应排队等待：%v", err)
	case <-time.After(60 * time.Millisecond):
	}
	a.store.mu.Lock()
	a.store.state.Tasks[0].Status = "succeeded"
	a.signalReleaseQueueLocked("srv-1")
	a.store.mu.Unlock()
	select {
	case err := <-dbBlocked:
		if err != nil {
			t.Fatalf("数据库发布结束后前端应恢复获得名额：%v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("数据库发布结束后前端未被唤醒")
	}
}
