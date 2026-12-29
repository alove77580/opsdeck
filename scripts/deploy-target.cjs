// 作者：Lethe；创建日期：2026-12-12。
// 桌面版本探测与打包共用目标配置，覆盖目标后不再探测默认服务器。
function deployOrigins(env = process.env) {
  if (env.AUTOSHIP_DEPLOY_ORIGINS?.trim()) {
    return env.AUTOSHIP_DEPLOY_ORIGINS.split(',').map(value => normalizeOrigin(value.trim()));
  }
  if (env.AUTOSHIP_DEPLOY_ORIGIN?.trim()) return [normalizeOrigin(env.AUTOSHIP_DEPLOY_ORIGIN.trim())];
  if (env.AUTOSHIP_DEPLOY_HOST?.trim() || env.AUTOSHIP_DEPLOY_HTTP_PORT?.trim()) {
    const host = env.AUTOSHIP_DEPLOY_HOST?.trim() || '10.0.0.10';
    const port = env.AUTOSHIP_DEPLOY_HTTP_PORT?.trim() || '18092';
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535 || /[\s/@?#]/.test(host)) throw Error('部署主机或 HTTP 端口无效');
    const authority = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
    return [normalizeOrigin(`http://${authority}:${port}`)];
  }
  return ['http://10.0.0.10:18092', 'http://203.0.113.10:8888'];
}
function normalizeOrigin(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw Error('部署服务地址必须是无凭据的 HTTP(S) 源地址');
  return url.origin;
}
module.exports = { deployOrigins };
