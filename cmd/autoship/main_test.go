// 作者：Lethe；创建日期：2026-12-14。
package main

import (
	"io"
	"testing"
	"time"
)

func TestIsLoopbackListenAddr(t *testing.T) {
	allowed := []string{
		"127.0.0.1:0",
		"127.0.0.1:8088",
		"127.0.1.1:18092",
		"localhost:0",
		"localhost:8088",
		"[::1]:0",
		"[::1]:8088",
	}
	for _, addr := range allowed {
		if !isLoopbackListenAddr(addr) {
			t.Fatalf("期望回环地址被允许：%s", addr)
		}
	}
	blocked := []string{
		":8088",
		"0.0.0.0:8088",
		"[::]:8088",
		"10.0.0.10:18092",
		"203.0.113.10:8888",
		"example.com:8088",
		"invalid-addr",
	}
	for _, addr := range blocked {
		if isLoopbackListenAddr(addr) {
			t.Fatalf("期望非回环地址被拒绝：%s", addr)
		}
	}
}

func TestWatchStdinEOFTriggersCallback(t *testing.T) {
	pr, pw := io.Pipe()
	done := make(chan struct{})
	go watchStdinEOF(pr, func() { close(done) })
	_, _ = pw.Write([]byte("keepalive\n"))
	select {
	case <-done:
		t.Fatal("stdin 未关闭前不应触发停机回调")
	case <-time.After(30 * time.Millisecond):
	}
	_ = pw.Close()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("stdin 关闭后未在预期时间内触发停机回调")
	}
}
