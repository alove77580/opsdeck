// 作者：Lethe；创建日期：2026-12-20。
package app

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// 所有公开分发请求在实际拨号时拒绝内网地址，重定向和 DNS 重新解析也不能绕过。
var distributionHTTPClient = &http.Client{Transport: &http.Transport{
	DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil {
			return nil, err
		}
		addresses, err := net.DefaultResolver.LookupIPAddr(ctx, host)
		if err != nil {
			return nil, err
		}
		if len(addresses) == 0 {
			return nil, errors.New("分发地址无法解析")
		}
		for _, item := range addresses {
			if netPrivateDistributionHost(item.IP.String()) || !item.IP.IsGlobalUnicast() {
				return nil, errors.New("分发地址不能指向内网")
			}
		}
		var failure error
		for _, item := range addresses {
			conn, err := (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}).DialContext(ctx, network, net.JoinHostPort(item.IP.String(), port))
			if err == nil {
				return distributionReadDeadline{conn}, nil
			}
			failure = err
		}
		return nil, failure
	},
	TLSHandshakeTimeout: 10 * time.Second, ResponseHeaderTimeout: 15 * time.Second, IdleConnTimeout: 60 * time.Second,
}, CheckRedirect: func(req *http.Request, via []*http.Request) error {
	if len(via) >= 5 {
		return errors.New("分发重定向过多")
	}
	return validatePublicDistributionURL(req.URL.String())
}}

// 下载期间三十秒没有收到任何字节即尝试下一线路，避免首选代理长期卡住进度。
type distributionReadDeadline struct{ net.Conn }

func (c distributionReadDeadline) Read(b []byte) (int, error) {
	if err := c.Conn.SetReadDeadline(time.Now().Add(30 * time.Second)); err != nil {
		return 0, err
	}
	return c.Conn.Read(b)
}

func validatePublicDistributionURL(address string) error {
	u, err := url.Parse(address)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Fragment != "" || u.Port() != "" {
		return errors.New("公共分发地址必须使用 HTTPS")
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") || netPrivateDistributionHost(host) {
		return errors.New("公共分发地址不能指向本机或内网")
	}
	return nil
}

func (a *App) publicDistributionConfigHTTP(w http.ResponseWriter, r *http.Request) {
	s := a.distributionState()
	s.mu.Lock()
	c := s.config
	s.mu.Unlock()
	if err := validateDistributionConfig(c); err != nil {
		fail(w, 503, "公开分发配置暂不可用")
		return
	}
	if c.Mirrors == nil {
		c.Mirrors = []string{}
	}
	w.Header().Set("Cache-Control", "public, max-age=300")
	writeJSON(w, 200, c)
}

// effectiveServerDistribution 不写商业后台设置；远端失败依次采用成功缓存和本机配置。
func (a *App) effectiveServerDistribution(ctx context.Context) distributionConfig {
	s := a.distributionState()
	s.mu.Lock()
	local := s.config
	s.mu.Unlock()
	fallback := distributionConfig{Repository: "alove77580/opsdeck", Mirrors: append([]string(nil), defaultDistributionMirrors...)}
	if validateDistributionConfig(local) == nil {
		fallback = local
	}
	address := strings.TrimSpace(os.Getenv("AUTOSHIP_DISTRIBUTION_CONFIG_URL"))
	if address == "" {
		return fallback
	}
	s.mu.Lock()
	if s.publicConfigURL != address {
		s.publicConfigURL = address
		s.publicConfig = nil
		s.publicConfigLoaded = false
	}
	if !s.publicConfigLoaded {
		s.publicConfigLoaded = true
		// 缓存绑定来源地址，切换云端配置地址不会沿用其他来源的线路。
		var cached struct {
			URL    string             `json:"url"`
			Config distributionConfig `json:"config"`
		}
		name := filepath.Join(a.updateRoot(), "distribution-config-cache.json")
		if regularDownloadPath(a.updateRoot(), name) {
			if raw, err := os.ReadFile(name); err == nil && len(raw) < 64<<10 && json.Unmarshal(raw, &cached) == nil && cached.URL == address && validateDistributionConfig(cached.Config) == nil {
				s.publicConfig = &cached.Config
			}
		}
	}
	if s.publicConfig != nil {
		fallback = *s.publicConfig
	}
	s.mu.Unlock()
	if validatePublicDistributionURL(address) != nil {
		return fallback
	}
	requestCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	raw, err := fetchDistributionJSON(requestCtx, []string{address}, 64<<10)
	if err != nil {
		return fallback
	}
	var c distributionConfig
	if json.Unmarshal(raw, &c) != nil || validateDistributionConfig(c) != nil {
		return fallback
	}
	s.mu.Lock()
	s.publicConfig = &c
	s.mu.Unlock()
	if safeUpdateDirectories(a.updateRoot(), a.updateRoot()) == nil {
		_ = writeDistributionJSON(filepath.Join(a.updateRoot(), "distribution-config-cache.json"), struct {
			URL    string             `json:"url"`
			Config distributionConfig `json:"config"`
		}{address, c})
	}
	return c
}
