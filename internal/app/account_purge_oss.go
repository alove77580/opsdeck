//go:build !commercial

// 作者：Lethe；创建日期：2026-12-20。
package app

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
)

// accountOSSPoints 保留商业账本其余字段，支持商业版数据切换到开源构建后的账号清理。
func (a *App) accountOSSPoints(id string, purge bool) (int, error) {
	s := a.pointsState()
	s.mu.Lock()
	defer s.mu.Unlock()
	path := filepath.Join(a.store.dir, "points-store.json")
	raw, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	var data map[string]json.RawMessage
	if err = json.Unmarshal(raw, &data); err != nil {
		return 0, err
	}
	if pending := data["pending"]; len(pending) > 0 && string(pending) != "null" {
		return 0, errors.New("商业积分账本存在未恢复事务，请用商业构建恢复后重试")
	}
	var entries []map[string]json.RawMessage
	if err = json.Unmarshal(data["ledger"], &entries); err != nil {
		return 0, err
	}
	n := 0
	kept := keepAccountData(entries, func(v map[string]json.RawMessage) bool {
		var uid string
		_ = json.Unmarshal(v["userId"], &uid)
		if uid == id {
			n++
			return false
		}
		return true
	})
	if purge {
		data["ledger"], err = json.Marshal(kept)
		if err == nil {
			err = writeDistributionJSON(path, data)
		}
	}
	return n, err
}
func (a *App) accountPointsCount(id string) (int, error) { return a.accountOSSPoints(id, false) }
func (a *App) purgeAccountPoints(id string) error        { _, err := a.accountOSSPoints(id, true); return err }
