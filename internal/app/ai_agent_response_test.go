// 作者：Lethe；创建日期：2026-12-12。
package app

import (
	"context"
	"net/http"
	"strings"
	"testing"
)

func TestAgentResponseLimit(t *testing.T) {
	for _, tc := range []struct {
		name     string
		chunks   []int
		overflow bool
	}{
		{"恰好上限", []int{aiAgentResponseLimit}, false},
		{"单块超限", []int{aiAgentResponseLimit + 1}, true},
		{"累计超限", []int{aiAgentResponseLimit - 1, 2, 1}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := &aiAgentResponse{header: make(http.Header)}
			w.Header().Set("X-Test", "ok")
			w.WriteHeader(201)
			w.WriteHeader(500)
			for _, size := range tc.chunks {
				_, _ = w.Write([]byte(strings.Repeat("x", size)))
			}
			if w.overflow != tc.overflow || w.Body.Len() > aiAgentResponseLimit || w.Code != 201 || w.Header().Get("X-Test") != "ok" {
				t.Fatalf("响应边界错误：%d %d %v", w.Code, w.Body.Len(), w.overflow)
			}
			if tc.overflow {
				if _, err := w.Write([]byte("x")); err == nil {
					t.Fatal("超限后继续写入")
				}
			}
		})
	}
	for _, tc := range []struct {
		name   string
		status int
		body   string
		bad    bool
	}{
		{"隐式成功", 0, `{"ok":true}`, false}, {"错误响应", 403, `{"error":"拒绝执行"}`, true}, {"超限响应", 200, strings.Repeat("x", aiAgentResponseLimit+1), true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := &aiAgentRuntime{handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				if tc.status != 0 {
					w.WriteHeader(tc.status)
				}
				_, _ = w.Write([]byte(tc.body))
			})}
			got, err := r.call(context.Background(), "GET", "/api/test", nil)
			if (err != nil) != tc.bad || (!tc.bad && got != tc.body) {
				t.Fatalf("接口响应错误：%q %v", got, err)
			}
		})
	}
}
