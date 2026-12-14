// 作者：Lethe；创建日期：2026-12-12。
package app

import (
	"context"
	"errors"
	"net"
	"net/http"
	"os"
	"strings"
	"time"
)

// outboundIPAllowed 默认仅允许公网。内网部署可设置 AUTOSHIP_ALLOW_PRIVATE_URLS=true，
// 或用 AUTOSHIP_ALLOWED_URL_CIDRS 配置逗号分隔的最小网段白名单；无效网段不放行。
func outboundIPAllowed(ip net.IP) bool {
	if ip == nil {
		return false
	}
	if strings.EqualFold(strings.TrimSpace(os.Getenv("AUTOSHIP_ALLOW_PRIVATE_URLS")), "true") {
		return true
	}
	for _, value := range strings.Split(os.Getenv("AUTOSHIP_ALLOWED_URL_CIDRS"), ",") {
		_, network, err := net.ParseCIDR(strings.TrimSpace(value))
		if err == nil && network.Contains(ip) {
			return true
		}
	}
	return ip.IsGlobalUnicast() && !ip.IsPrivate() && !ip.IsLoopback() && !ip.IsLinkLocalUnicast() && !ip.IsLinkLocalMulticast()
}

// dialOutbound 只连接已校验的解析结果，禁止二次解析与代理绕过，阻断 DNS 重绑定。
func dialOutbound(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, errors.New("外部接口地址无效")
	}
	ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
	if err != nil || len(ips) == 0 {
		return nil, errors.New("外部接口域名解析失败")
	}
	for _, ip := range ips {
		if ip.Zone != "" || !outboundIPAllowed(ip.IP) {
			return nil, errors.New("外部接口禁止访问内网或特殊地址，请由管理员配置允许网段")
		}
	}
	dialer := net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}
	for _, ip := range ips {
		conn, dialErr := dialer.DialContext(ctx, network, net.JoinHostPort(ip.IP.String(), port))
		if dialErr == nil {
			return conn, nil
		}
		err = dialErr
	}
	return nil, err
}

func outboundTransport() *http.Transport {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	transport.DialContext = dialOutbound
	return transport
}
