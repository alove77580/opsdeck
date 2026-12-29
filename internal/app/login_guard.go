// 作者：Lethe；创建日期：2026-11-04。
package app

import (
	"bufio"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"net"
	"net/http"
	"os"
	"strings"
	"time"
)

const (
	loginAttemptCapacity = 10000 // 达到容量后拒绝新来源或账号，不驱逐有效限流记录
	loginWindow          = 15 * time.Minute
	loginAccountLimit    = 10 // 同一来源对同一账号的尝试上限，防止口令猜测
	loginAddressLimit    = 50 // 同一来源对全部账号的尝试上限，防止批量账号试探
)

// parseTrustedProxies 解析受信任反向代理。未配置时仅信任本机回环，以及容器内的默认网关：
// Docker 端口映射时，宿主机上的 1Panel/OpenResty 经 docker-proxy 转发，容器看到的来源即为网关；
// 外部客户端经 DNAT 进入时保留自身地址，不会被当作代理。配置 none 表示不信任任何代理。
func parseTrustedProxies(value string) ([]*net.IPNet, error) {
	value = strings.TrimSpace(value)
	if strings.EqualFold(value, "none") {
		return nil, nil
	}
	if value == "" {
		_, v4, _ := net.ParseCIDR("127.0.0.0/8")
		_, v6, _ := net.ParseCIDR("::1/128")
		out := []*net.IPNet{v4, v6}
		if _, err := os.Stat("/.dockerenv"); err == nil {
			if gateway := defaultGateway("/proc/net/route"); gateway != nil {
				out = append(out, &net.IPNet{IP: gateway, Mask: net.CIDRMask(32, 32)})
			}
		}
		return out, nil
	}
	var out []*net.IPNet
	for _, item := range strings.Split(value, ",") {
		item = strings.TrimSpace(item)
		if item == "" {
			continue
		}
		if !strings.Contains(item, "/") {
			ip := net.ParseIP(item)
			if ip == nil {
				return nil, errors.New("AUTOSHIP_TRUSTED_PROXIES 包含无效地址：" + item)
			}
			bits := 128
			if ip.To4() != nil {
				ip, bits = ip.To4(), 32
			}
			out = append(out, &net.IPNet{IP: ip, Mask: net.CIDRMask(bits, bits)})
			continue
		}
		_, network, err := net.ParseCIDR(item)
		if err != nil {
			return nil, errors.New("AUTOSHIP_TRUSTED_PROXIES 包含无效网段：" + item)
		}
		out = append(out, network)
	}
	return out, nil
}

// defaultGateway 读取 Linux 路由表中的 IPv4 默认网关；读取失败时返回空，不影响启动。
func defaultGateway(path string) net.IP {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) < 3 || fields[1] != "00000000" {
			continue
		}
		raw, err := hex.DecodeString(fields[2])
		if err != nil || len(raw) != 4 {
			continue
		}
		// 路由表按主机字节序（小端）记录地址。
		value := binary.LittleEndian.Uint32(raw)
		if value == 0 {
			continue
		}
		ip := make(net.IP, 4)
		binary.BigEndian.PutUint32(ip, value)
		return ip
	}
	return nil
}

func (a *App) trustedProxy(ip net.IP) bool {
	for _, network := range a.trustedProxies {
		if network.Contains(ip) {
			return true
		}
	}
	return false
}

// clientIP 仅在直连来源是受信任代理时采用转发头，并从右向左取第一个非代理地址，
// 客户端自行伪造的 X-Forwarded-For 前缀不会被采用。
func (a *App) clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	remote := net.ParseIP(host)
	if remote == nil || !a.trustedProxy(remote) {
		return host
	}
	if forwarded := r.Header.Values("X-Forwarded-For"); len(forwarded) > 0 {
		parts := strings.Split(strings.Join(forwarded, ","), ",")
		for i := len(parts) - 1; i >= 0; i-- {
			ip := net.ParseIP(strings.TrimSpace(parts[i]))
			if ip == nil {
				// 转发链格式异常时不再继续向左信任，按直连来源计数。
				return host
			}
			if !a.trustedProxy(ip) {
				return ip.String()
			}
		}
	}
	if ip := net.ParseIP(strings.TrimSpace(r.Header.Get("X-Real-IP"))); ip != nil {
		return ip.String()
	}
	return host
}

// loginAttempt 记录一次登录尝试并返回是否超限。按“来源＋账号”计数，
// 反向代理未正确识别来源时，一个人输错密码也不会锁住其他账号。
func (a *App) loginAttempt(ip, username string) bool {
	if len(username) > 128 {
		username = username[:128]
	}
	now := time.Now()
	a.mu.Lock()
	defer a.mu.Unlock()
	for key, item := range a.attempts {
		if now.Sub(item.Since) > loginWindow {
			delete(a.attempts, key)
		}
	}
	if a.attempts == nil {
		a.attempts = make(map[string]attempt)
	}
	addressKey := "address\x00" + ip
	address, exists := a.attempts[addressKey]
	if exists && address.Count >= loginAddressLimit {
		return true
	}
	if !exists {
		if len(a.attempts) >= loginAttemptCapacity {
			return true
		}
		address.Since = now
	}
	address.Count++
	a.attempts[addressKey] = address
	accountKey := "account\x00" + ip + "\x00" + username
	account, exists := a.attempts[accountKey]
	if !exists {
		if len(a.attempts) >= loginAttemptCapacity {
			return true
		}
		account.Since = now
	}
	if account.Count >= loginAccountLimit {
		return true
	}
	account.Count++
	a.attempts[accountKey] = account
	return false
}

// loginSucceeded 只清除该账号的失败计数；来源总计数保留到窗口结束，避免用有效账号反复重置。
// 调用方需持有 a.mu。
func (a *App) loginSucceeded(ip, username string) {
	if len(username) > 128 {
		username = username[:128]
	}
	delete(a.attempts, "account\x00"+ip+"\x00"+username)
}
