// 作者：Lethe；创建日期：2026-12-12。
package app

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSSEWriterCredentialBoundaries(t *testing.T) {
	for _, tc := range []struct {
		name, input, want string
		secrets           []string
	}{
		{"空凭据", "中文完成", "中文完成", []string{""}},
		{"重复及首尾凭据", "口令-示例正常口令-示例口令-示例", "[已隐藏]正常[已隐藏][已隐藏]", []string{"口令-示例", ""}},
		{"多行密钥", "前缀key\nline尾部", "前缀[已隐藏]尾部", []string{"key\nline"}},
		{"单字节凭据", "x正文x", "[已隐藏]正文[已隐藏]", []string{"x"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for size := 1; size <= len(tc.input)+1; size++ {
				r := httptest.NewRecorder()
				w := &sseWriter{w: r, secrets: tc.secrets}
				for i := 0; i < len(tc.input); i += size {
					end := i + size
					if end > len(tc.input) {
						end = len(tc.input)
					}
					n, err := w.Write([]byte(tc.input[i:end]))
					if n != end-i || err != nil {
						t.Fatalf("写入失败：%d %v", n, err)
					}
				}
				w.flush()
				w.flush()
				output := ""
				for _, line := range strings.Split(r.Body.String(), "\n") {
					if strings.HasPrefix(line, "data: ") {
						var event struct {
							Text string `json:"text"`
						}
						if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &event); err != nil {
							t.Fatal(err)
						}
						output += event.Text
					}
				}
				if output != tc.want || w.buffer != "" {
					t.Fatalf("块大小 %d：%q", size, output)
				}
			}
		})
	}
}

func TestRollbackBackupRootBoundaries(t *testing.T) {
	server, task := strings.Repeat("a", 32), strings.Repeat("b", 32)
	suffix := "/" + server + "/" + task
	for _, tc := range []struct{ name, directory, want string }{
		{"正常目录", "/vol1/备份" + suffix, "/vol1/备份"},
		{"相对目录", "backup" + suffix, ""},
		{"根目录", suffix, ""},
		{"点段", "/vol1/../backup" + suffix, ""},
		{"重复分隔符", "/vol1//backup" + suffix, ""},
		{"尾部分隔符", "/vol1/backup" + suffix + "/", ""},
		{"跨服务器", "/vol1/backup/" + task + "/" + task, ""},
		{"跨任务", "/vol1/backup/" + server + "/" + server, ""},
		{"临时目录", "/tmp" + suffix, ""},
		{"临时子目录", "/var/tmp/x" + suffix, ""},
		{"伪文件系统", "/proc" + suffix, ""},
		{"控制字符", "/vol1/a\n" + suffix, ""},
		{"空字符", "/vol1/a\x00" + suffix, ""},
		{"反斜线", "/vol1/a\\b" + suffix, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := rollbackBackupRoot(tc.directory, server, task)
			if got != tc.want || (err != nil) != (tc.want == "") {
				t.Fatalf("目录校验错误：%q %v", got, err)
			}
		})
	}
	for _, id := range []string{"", "../x", strings.Repeat("A", 32), strings.Repeat("a", 31)} {
		if _, err := rollbackBackupRoot("/vol1/backup"+suffix, id, task); err == nil {
			t.Fatal("非法编号被接受")
		}
	}
}

func TestScriptPathBoundaries(t *testing.T) {
	for _, tc := range []struct {
		path string
		want bool
	}{
		{"/opt/运维/run.sh", true}, {"run.sh", false}, {"/opt/../run.sh", false}, {"/opt//run.sh", false}, {"/run.SH", false}, {"/run.sh/", false}, {"/a\x00.sh", false}, {"/a\n.sh", false}, {"/a\r.sh", false}, {"/" + strings.Repeat("a", 1020) + ".sh", true}, {"/" + strings.Repeat("a", 1021) + ".sh", false},
	} {
		if got := validScriptPath(tc.path); got != tc.want {
			t.Errorf("路径 %q：%v", tc.path, got)
		}
	}
}
