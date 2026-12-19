// 作者：Lethe；创建日期：2026-12-20。
// 官方中继池管理员批量延迟测速接口：并发 TCP 建连探活并返回毫秒级延迟。
package app

import (
	"fmt"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

type relayPingResult struct {
	ID        string    `json:"id"`
	OK        bool      `json:"ok"`
	LatencyMs int64     `json:"latencyMs"`
	Error     string    `json:"error,omitempty"`
	CheckedAt time.Time `json:"checkedAt"`
}

func probeRelayTCP(host string, port int, timeout time.Duration) (int64, error) {
	addr := net.JoinHostPort(strings.TrimSpace(host), fmt.Sprintf("%d", port))
	start := time.Now()
	conn, err := net.DialTimeout("tcp", addr, timeout)
	if err != nil {
		return -1, err
	}
	_ = conn.Close()
	ms := time.Since(start).Milliseconds()
	if ms < 1 {
		ms = 1
	}
	return ms, nil
}

// adminRelaysPingHTTP 支持管理员对单个或全部官方中继节点执行并发 TCP 延迟测速。
func (a *App) adminRelaysPingHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	var req struct {
		IDs []string `json:"ids"`
	}
	if r.ContentLength > 0 {
		if !decode(w, r, &req) {
			return
		}
	}
	wanted := map[string]bool{}
	for _, id := range req.IDs {
		id = strings.TrimSpace(id)
		if id != "" {
			wanted[id] = true
		}
	}

	type target struct {
		id   string
		host string
		port int
	}
	s := a.relayState()
	s.mu.Lock()
	targets := make([]target, 0, len(s.nodes))
	for _, node := range s.nodes {
		if len(wanted) > 0 && !wanted[node.ID] {
			continue
		}
		targets = append(targets, target{id: node.ID, host: strings.TrimSpace(node.Host), port: node.Port})
	}
	s.mu.Unlock()

	now := a.now()
	results := make([]relayPingResult, len(targets))
	var wg sync.WaitGroup
	sem := make(chan struct{}, 16)
	for i, tgt := range targets {
		wg.Add(1)
		go func(idx int, t target) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			if t.host == "" || !isValidPublicRelayHost(t.host) {
				results[idx] = relayPingResult{
					ID:        t.id,
					OK:        false,
					LatencyMs: -1,
					Error:     "节点尚未上报有效公网地址",
					CheckedAt: now,
				}
				return
			}
			lat, err := probeRelayTCP(t.host, t.port, 3*time.Second)
			if err != nil {
				results[idx] = relayPingResult{
					ID:        t.id,
					OK:        false,
					LatencyMs: -1,
					Error:     "连接超时或不可达",
					CheckedAt: now,
				}
				return
			}
			results[idx] = relayPingResult{
				ID:        t.id,
				OK:        true,
				LatencyMs: lat,
				CheckedAt: now,
			}
		}(i, tgt)
	}
	wg.Wait()
	writeJSON(w, 200, map[string]any{
		"results":   results,
		"checkedAt": now,
	})
}
