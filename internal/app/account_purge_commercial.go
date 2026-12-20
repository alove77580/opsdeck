//go:build commercial

// 作者：Lethe；创建日期：2026-12-20。
package app

import "errors"

func (a *App) accountPointsCount(id string) (int, error) {
	s := a.pointsState()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.loadErr != nil {
		return 0, s.loadErr
	}
	if s.Pending != nil {
		return 0, errors.New("积分事务尚未恢复，请重启后重试")
	}
	n := 0
	for _, v := range s.Ledger {
		if v.UserID == id {
			n++
		}
	}
	return n, nil
}

func (a *App) purgeAccountPoints(id string) error {
	s := a.pointsState()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.loadErr != nil {
		return s.loadErr
	}
	if s.Pending != nil {
		return errors.New("积分事务尚未恢复，不能删除账号")
	}
	old := s.Ledger
	s.Ledger = keepAccountData(old, func(v PointsLedgerEntry) bool { return v.UserID != id })
	if err := a.persistPointsLocked(s); err != nil {
		s.Ledger = old
		return err
	}
	return nil
}
