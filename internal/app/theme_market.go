// 作者：Lethe；创建日期：2027-01-02。
package app

import (
	"net/http"
	"regexp"
	"strings"
)

// themeMarketPathPattern 只放行签名主题目录、版本化主题包、签名清单及命名规范的预览图。
var themeMarketPathPattern = regexp.MustCompile(`^themes/[a-z][a-z0-9]*(?:-[a-z0-9]+)+/versions/[0-9]+\.[0-9]+\.[0-9]+/(?:package\.ostp|release\.json|[a-z][a-z0-9]*(?:-[a-z0-9]+)+-[0-9]+\.[0-9]+\.[0-9]+-preview\.(?:svg|png|jpg|jpeg|webp))$`)

// themeMarketHTTP 仅提供经服务端验签缓存的 /theme-market/ 元数据与下载跳转，不读取本地未验签目录。
func (a *App) themeMarketHTTP(w http.ResponseWriter, r *http.Request) {
	relative := strings.TrimPrefix(r.URL.Path, "/theme-market/")
	allowed := relative == "themes-catalog.json" || relative == "themes-catalog-beta.json" || themeMarketPathPattern.MatchString(relative)
	if !allowed {
		http.NotFound(w, r)
		return
	}
	if a.serveDistribution(w, r) {
		return
	}
	http.NotFound(w, r)
}
