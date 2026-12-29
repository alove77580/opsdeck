// 作者：Lethe；创建日期：2026-12-12。
package app

import (
	"bytes"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestTerminalPIDWriterBoundaries(t *testing.T) {
	marker := "\x1b]777;autoship-test;"
	for _, tc := range []struct {
		name, value string
		want        int64
		bad         bool
	}{
		{"正常", "1234\a", 1234, false}, {"最小", "1\a", 1, false}, {"最大", "2147483647\a", 2147483647, false}, {"零", "0\a", 0, true}, {"负数", "-1\a", 0, true}, {"非数字", "abc\a", 0, true}, {"空编号", "\a", 0, true}, {"溢出", "2147483648\a", 0, true}, {"超长未终止", strings.Repeat("1", 25), 0, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for size := 1; size <= len(marker+tc.value)+1; size++ {
				var out bytes.Buffer
				var pid atomic.Int64
				w := &terminalPIDWriter{out: &out, marker: []byte(marker), pid: &pid}
				input := "前文" + marker + tc.value + "正文"
				failed := false
				for i := 0; i < len(input); i += size {
					end := i + size
					if end > len(input) {
						end = len(input)
					}
					n, err := w.Write([]byte(input[i:end]))
					if err != nil {
						failed = true
						break
					}
					if n != end-i {
						t.Fatal("写入长度不符")
					}
				}
				if failed != tc.bad || pid.Load() != tc.want {
					t.Fatalf("块大小 %d：pid=%d，失败=%v", size, pid.Load(), failed)
				}
				if !tc.bad {
					if out.String() != "前文正文" {
						t.Fatalf("输出泄露控制帧：%q", out.String())
					}
					_, err := w.Write([]byte(marker + "99\a"))
					if err != nil || pid.Load() != tc.want || !strings.HasSuffix(out.String(), marker+"99\a") {
						t.Fatal("重复帧修改了已捕获 PID")
					}
				}
			}
		})
	}
}

func TestTerminalOriginBoundaries(t *testing.T) {
	for _, tc := range []struct {
		origin string
		want   bool
	}{
		{"http://example.test:8080", true}, {"https://example.test:8080", true}, {"", false}, {"null", false}, {"http://other.test:8080", false}, {"http://example.test", false}, {"http://example.test:8081", false}, {"http://user@example.test:8080", false}, {"file://example.test:8080", false}, {"//example.test:8080", false}, {"http://%zz", false},
	} {
		t.Run(tc.origin, func(t *testing.T) {
			r := httptest.NewRequest("GET", "http://example.test:8080/", nil)
			r.Header.Set("Origin", tc.origin)
			if got := terminalOrigin(r); got != tc.want {
				t.Fatalf("来源校验错误：%v", got)
			}
		})
	}
}
