// 作者：Lethe；创建日期：2026-12-11。
// 令牌只属于当前插件窗口，SDK 不接受插件 ID 或任意宿主接口地址。
(() => {
  if (window !== window.top || location.pathname.startsWith('/packs/')) return;
  const token = '__TOKEN__';
  const call = async (method, value) => {
    const response = await fetch('/host', { method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json', 'X-Plugin-Token': token }, body: JSON.stringify({ method, value }) });
    const body = await response.json();
    if (!response.ok || body.error) throw Error(body.error || '插件宿主请求失败');
    return body.value;
  };
  Object.defineProperty(window, 'opsdeckPlugin', { configurable: false, writable: false, value: Object.freeze({
    apiVersion: 2,
    storage: Object.freeze({ get: key => call('storage.get', { key }), set: (key, data) => call('storage.set', { key, data }), remove: key => call('storage.remove', { key }), legacy: key => call('storage.legacy', { key }), removeLegacy: key => call('storage.removeLegacy', { key }) }),
    secrets: Object.freeze({ get: key => call('secrets.get', { key }), set: (key, data) => call('secrets.set', { key, data }), remove: key => call('secrets.remove', { key }) }),
    window: Object.freeze({ control: (op, extra = {}) => call('window.control', { ...extra, op }), open: window => call('window.open', { window }) }),
    theme: Object.freeze({ set: theme => call('theme.set', { theme }) }),
    session: Object.freeze({ get: path => call('session.get', { path }) }),
    tray: Object.freeze({ publish: card => call('tray.publish', card) }),
    notifications: Object.freeze({ show: (title, body) => call('notifications.show', { title, body }) }),
    background: Object.freeze({ status: () => call('background.status', {}) }),
    localSystem: Object.freeze(Object.fromEntries(['paths', 'stat', 'read', 'list', 'mkdir', 'write', 'remove', 'rename', 'exec'].map(method => [method, value => call('localSystem.' + method, value || {})]))),
    http: Object.freeze({ get: (url, headers = {}) => call('http.request', { url, headers }), configure: origin => call('http.configure', { origin }), configureProxy: proxy => call('http.configureProxy', proxy || {}) }),
    cloud: Object.freeze({
      status: () => call('cloud.status', {}),
      listSaves: () => call('cloud.listSaves', {}),
      getSave: slot => call('cloud.getSave', { slot }),
      putSave: (slot, data, opts = {}) => call('cloud.putSave', { ...(opts || {}), slot, data }),
      deleteSave: slot => call('cloud.deleteSave', { slot }),
      arcade: (action, payload = {}) => call('cloud.arcade', { action, payload }),
      cacheGet: key => call('cloud.cacheGet', { key }),
      cacheSet: (key, data) => call('cloud.cacheSet', { key, data }),
      cacheRemove: key => call('cloud.cacheRemove', { key }),
      legacyClaimStatus: () => call('cloud.legacyClaimStatus', {}),
      claimLegacy: () => call('cloud.claimLegacy', {})
    }),
    packs: Object.freeze({
      list: () => call('packs.list', {}),
      status: packId => call('packs.status', typeof packId === 'string' ? { packId } : (packId || {})),
      setSource: (packId, url) => call('packs.setSource', { packId, url }),
      install: (packId, url) => call('packs.install', url === undefined ? { packId } : { packId, url }),
      cancel: packId => call('packs.cancel', typeof packId === 'string' ? { packId } : (packId || {})),
      remove: packId => call('packs.remove', typeof packId === 'string' ? { packId } : (packId || {}))
    }),
    lan: Object.freeze({
      getState: () => call('lan.getState', {}),
      setProfile: value => call('lan.setProfile', value || {}),
      refreshPeers: () => call('lan.refreshPeers', {}),
      probePeer: value => call('lan.probePeer', value || {}),
      createRoom: value => call('lan.createRoom', value || {}),
      leaveRoom: () => call('lan.leaveRoom', {}),
      invitePeer: value => call('lan.invitePeer', value || {}),
      cancelInvite: value => call('lan.cancelInvite', value || {}),
      replyInvite: value => call('lan.replyInvite', value || {}),
      consumePendingJoin: () => call('lan.consumePendingJoin', {}),
      fillWithAi: value => call('lan.fillWithAi', value || {}),
      startGame: value => call('lan.startGame', value || {}),
      sendAction: value => call('lan.sendAction', value || {}),
      endGame: value => call('lan.endGame', value || {}),
      resyncRound: value => call('lan.resyncRound', value || {}),
      spectateRoom: value => call('lan.spectateRoom', value || {}),
      getPeerRoomInfo: value => call('lan.getPeerRoomInfo', value || {}),
      listMatchRecords: () => call('lan.listMatchRecords', {}),
      resumeMatch: value => call('lan.resumeMatch', value || {}),
      deleteMatchRecord: value => call('lan.deleteMatchRecord', value || {}),
      setBackgroundEnabled: value => call('lan.setBackgroundEnabled', value || {}),
      dismissFirewallHint: () => call('lan.dismissFirewallHint', {}),
      getInvite: () => call('lan.getInvite', {}),
      getEconomyLedger: () => call('lan.getEconomyLedger', {}),
      syncEconomyBalance: value => call('lan.syncEconomyBalance', value || {}),
      requestLoan: value => call('lan.requestLoan', value || {}),
      decideLoan: value => call('lan.decideLoan', value || {}),
      repayLoan: value => call('lan.repayLoan', value || {}),
      forgiveLoan: value => call('lan.forgiveLoan', value || {}),
      extendLoan: value => call('lan.extendLoan', value || {}),
      eventsUrl: () => `${location.origin.replace(/^http/, 'ws')}/lan-ws?token=${encodeURIComponent(token)}`
    })
  }) });
})();
