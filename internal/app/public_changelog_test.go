// 作者：Lethe；创建日期：2026-12-21。
package app

import (
	"testing"
)

func TestNormalizePublicReleasesAllPlatforms(t *testing.T) {
	raw := []githubPublicRelease{
		{
			Tag:         "desktop-v0.2.38",
			Name:        "desktop-v0.2.38",
			PublishedAt: "2026-12-21T08:39:23Z",
			Body:        "## v0.2.38 · 2026-12-21\n\n桌面客户端版本更新\n\n### 新功能\n\n- **更新日志**：支持四端筛选\n\n### 修复\n\n- 修复导航栏对齐问题\n",
			Assets: []distributionAsset{
				{Name: "OpsDeck-0.2.38-win-x64.exe", Size: 100},
			},
		},
		{
			Tag:         "server-v0.2.79",
			Name:        "server-v0.2.79",
			PublishedAt: "2026-12-21T08:27:37Z",
			Body:        "开源私有部署服务端发布包，包含 Docker 更新包及飞牛 .fpk 安装包。",
			Assets: []distributionAsset{
				{Name: "OpsDeck-server-0.2.79-linux-amd64.tar.gz", Size: 200},
				{Name: "OpsDeck-fnos-0.2.79-x86.fpk", Size: 300},
				{Name: "OpsDeck-fnos-0.2.79-arm.fpk", Size: 300},
			},
		},
		{
			Tag:         "server-v0.2.78",
			Name:        "server-v0.2.78",
			PublishedAt: "2026-12-21T03:26:52Z",
			Body:        "仅包含 Linux amd64 / arm64 后端与 Web 工作台。",
			Assets: []distributionAsset{
				{Name: "OpsDeck-server-0.2.78-linux-amd64.tar.gz", Size: 200},
			},
		},
		{
			Tag:         "relay-latest",
			Name:        "OpsDeck Relay (Linux amd64 / arm64)",
			PublishedAt: "2026-12-18T10:14:00Z",
			Body:        "云舵官方端到端 TLS 透传中继节点静态二进制。",
			Assets: []distributionAsset{
				{Name: "opsdeck-relay-linux-amd64", Size: 50},
				{Name: "opsdeck-relay-linux-arm64", Size: 50},
			},
		},
		{
			Tag:         "desktop-v9.9.9",
			Draft:       true,
			PublishedAt: "2026-12-22T00:00:00Z",
		},
	}

	got := normalizePublicReleases("alove77580/opsdeck", raw)
	if len(got) != 5 {
		t.Fatalf("expected 5 entries (desktop, server x2, fnos, relay), got %d", len(got))
	}

	byID := map[string]publicChangelogRelease{}
	for _, item := range got {
		byID[item.ID] = item
	}

	if d, ok := byID["desktop-0.2.38"]; !ok || d.Platform != "desktop" || len(d.Items) != 2 {
		t.Fatalf("desktop entry invalid: %+v", d)
	} else {
		if d.Items[0].Category != "feature" || d.Items[0].Title != "更新日志" {
			t.Fatalf("unexpected first desktop item: %+v", d.Items[0])
		}
		if d.Items[1].Category != "fix" {
			t.Fatalf("unexpected second desktop item: %+v", d.Items[1])
		}
	}

	if s, ok := byID["server-0.2.79"]; !ok || s.Platform != "server" || len(s.Summary) != 1 {
		t.Fatalf("server 0.2.79 invalid: %+v", s)
	}
	if s, ok := byID["server-0.2.78"]; !ok || s.Platform != "server" {
		t.Fatalf("server 0.2.78 invalid: %+v", s)
	}
	if f, ok := byID["fnos-0.2.79"]; !ok || f.Platform != "fnos" || len(f.Assets) != 2 {
		t.Fatalf("fnos 0.2.79 invalid: %+v", f)
	}
	if _, exists := byID["fnos-0.2.78"]; exists {
		t.Fatalf("server 0.2.78 has no fpk, should not create fnos entry")
	}
	if r, ok := byID["relay-relay-latest"]; !ok || r.Platform != "relay" || len(r.Items) != 1 {
		t.Fatalf("relay entry invalid: %+v", r)
	}
}
