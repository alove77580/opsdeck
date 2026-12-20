// 作者：Lethe；创建日期：2026-11-17。
package app

// migrateAIConfigsLocked 只在全库唯一账号能够明确归属时迁移旧配置。
// 多账号旧配置没有所有者信息，保留加密存档但不分配、不允许回退共用。
func (s *Store) migrateAIConfigsLocked() {
	if s.state.AIConfigs == nil {
		s.state.AIConfigs = map[string]AIConfig{}
	}
	if !s.state.AIConfigAccountScoped {
		if len(s.state.Users) == 1 && len(s.state.AIConfigs) == 0 && len(s.state.AIConfig.Providers) > 0 {
			s.state.AIConfigs[s.state.Users[0].ID] = s.state.AIConfig
			s.state.AIConfig = AIConfig{}
		}
		s.state.AIConfigAccountScoped = true
	}
}

// aiAccountConfigLocked 必须持有存储锁，始终仅查询指定账号，空配置不回退到其他账号。
func (a *App) aiAccountConfigLocked(actorID string) AIConfig {
	return a.store.state.AIConfigs[actorID]
}
