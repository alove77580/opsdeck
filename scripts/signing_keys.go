// 作者：Lethe；创建日期：2026-12-18。
// 后端与桌面构建共用同一份公开验签密钥，避免自行发行时遗漏另一处副本。
package signingkeys

import _ "embed"

//go:embed update-public.pem
var UpdatePublicKeyPEM string

//go:embed plugin-public.pem
var PluginPublicKeyPEM string
