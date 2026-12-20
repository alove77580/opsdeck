// 作者：Lethe；创建日期：2026-10-12。
package main

import (
	"autoship/internal/app"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"
)

func env(name, fallback string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return fallback
}

// isLoopbackListenAddr 判断监听地址是否仅绑定在本机回环接口，防止本机免密令牌模式暴露到局域网或公网。
func isLoopbackListenAddr(addr string) bool {
	host, _, err := net.SplitHostPort(strings.TrimSpace(addr))
	if err != nil {
		return false
	}
	host = strings.TrimSpace(host)
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// watchStdinEOF 监听标准输入关闭（如宿主桌面进程退出）并触发优雅停机，避免残留僵尸进程。
func watchStdinEOF(r io.Reader, onEOF func()) {
	_, _ = io.Copy(io.Discard, r)
	if onEOF != nil {
		onEOF()
	}
}

func main() {
	listenAddr := env("AUTOSHIP_LISTEN", "127.0.0.1:8088")
	if os.Getenv("AUTOSHIP_LOCAL_TOKEN") != "" && !isLoopbackListenAddr(listenAddr) {
		log.Fatalf("启用 AUTOSHIP_LOCAL_TOKEN 时仅允许监听本机回环地址，拒绝监听：%s", listenAddr)
	}
	a, err := app.New(env("AUTOSHIP_DATA_DIR", "data"), env("AUTOSHIP_WEB_DIR", "frontend/dist"))
	if err != nil {
		log.Fatal(err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if os.Getenv("AUTOSHIP_EXIT_ON_STDIN_EOF") == "1" {
		go watchStdinEOF(os.Stdin, stop)
	}
	var schedulers sync.WaitGroup
	for _, run := range []func(context.Context){a.RunBackupScheduler, a.RunReleaseScheduler, a.RunArtifactScheduler, a.RunCollabScheduler, a.RunDistributionScheduler} {
		schedulers.Add(1)
		go func(run func(context.Context)) { defer schedulers.Done(); run(ctx) }(run)
	}
	ln, err := net.Listen("tcp", listenAddr)
	if err != nil {
		log.Fatalf("监听地址 %s 失败：%v", listenAddr, err)
	}
	actualAddr := ln.Addr().String()
	server := &http.Server{Addr: actualAddr, Handler: a.Handler(), ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 1 << 20}
	log.Printf("OpsDeck 已启动，监听 %s", actualAddr)
	// 向标准输出打印约定握手行，供桌面宿主进程解析动态空闲端口。
	_, _ = fmt.Fprintf(os.Stdout, "AUTOSHIP_READY http://%s\n", actualAddr)
	serveErr := make(chan error, 1)
	go func() { serveErr <- server.Serve(ln) }()
	select {
	case <-a.UpdateShutdown():
		stop()
	case <-ctx.Done():
	case err := <-serveErr:
		if !errors.Is(err, http.ErrServerClosed) {
			log.Printf("HTTP 服务退出：%v", err)
		}
		stop()
	}
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := server.Shutdown(shutdownCtx); err != nil {
		log.Printf("HTTP 优雅停机失败：%v", err)
		_ = server.Close()
	}
	schedulers.Wait()
	if err := a.Close(); err != nil {
		log.Printf("关闭协作数据库失败：%v", err)
	}
}
