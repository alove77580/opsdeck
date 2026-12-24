// 作者：Lethe；创建日期：2026-12-24。
// 官网圣诞暖冬装扮配置：支持管理后台一键开启、自动限时（12 月 1–25 日北京时间生效，26 日 00:00 自动恢复原皮肤）与手动常驻预览。
package app

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	seasonalModeAuto   = "auto"
	seasonalModeAlways = "always"
)

var seasonalCST = time.FixedZone("CST", 8*3600)

// seasonalConfig 表示持久化在数据目录 seasonal.json 中的官网装扮开关配置。
type seasonalConfig struct {
	Enabled   bool      `json:"enabled"`
	Mode      string    `json:"mode"` // auto | always
	Decor     bool      `json:"decor"`
	FullTheme bool      `json:"fullTheme"`
	Snowfall  bool      `json:"snowfall"`
	UpdatedBy string    `json:"updatedBy,omitempty"`
	UpdatedAt time.Time `json:"updatedAt,omitempty"`
}

// seasonalResolvedState 表示面向官网前端与管理后台的实时生效状态。
type seasonalResolvedState struct {
	Enabled         bool      `json:"enabled"`
	Mode            string    `json:"mode"`
	InWindow        bool      `json:"inWindow"`
	Active          bool      `json:"active"`
	ExpiredAuto     bool      `json:"expiredAuto"`
	Decor           bool      `json:"decor"`
	FullTheme       bool      `json:"fullTheme"`
	Snowfall        bool      `json:"snowfall"`
	DecorActive     bool      `json:"decorActive"`
	FullThemeActive bool      `json:"fullThemeActive"`
	SnowActive      bool      `json:"snowActive"`
	SeasonKey       string    `json:"seasonKey"`
	Greeting        string    `json:"greeting"`
	EndsAt          string    `json:"endsAt"`
	UpdatedBy       string    `json:"updatedBy,omitempty"`
	UpdatedAt       time.Time `json:"updatedAt,omitempty"`
}

var seasonalFileMu sync.Mutex

func defaultSeasonalConfig() seasonalConfig {
	return seasonalConfig{
		Enabled:   false,
		Mode:      seasonalModeAuto,
		Decor:     true,
		FullTheme: true,
		Snowfall:  true,
	}
}

func normalizeSeasonalMode(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case seasonalModeAlways, "christmas":
		return seasonalModeAlways
	default:
		return seasonalModeAuto
	}
}

func isSeasonalChristmasWindow(now time.Time) bool {
	local := now.In(seasonalCST)
	return local.Month() == time.December && local.Day() >= 1 && local.Day() <= 25
}

func seasonalGreeting(now time.Time) string {
	local := now.In(seasonalCST)
	if local.Month() == time.December && local.Day() == 24 {
		return "平安夜快乐 · 暖冬限定装扮生效中"
	}
	if local.Month() == time.December && local.Day() == 25 {
		return "圣诞快乐 · 暖冬限定装扮生效中"
	}
	return "圣诞季暖冬限定装扮生效中"
}

func resolveSeasonalConfig(cfg seasonalConfig, now time.Time) seasonalResolvedState {
	mode := normalizeSeasonalMode(cfg.Mode)
	local := now.In(seasonalCST)
	inWindow := isSeasonalChristmasWindow(local)
	active := cfg.Enabled && (mode == seasonalModeAlways || inWindow)
	expiredAuto := cfg.Enabled && mode == seasonalModeAuto && !inWindow
	endsAt := time.Date(local.Year(), time.December, 25, 23, 59, 59, 0, seasonalCST).Format(time.RFC3339)

	return seasonalResolvedState{
		Enabled:         cfg.Enabled,
		Mode:            mode,
		InWindow:        inWindow,
		Active:          active,
		ExpiredAuto:     expiredAuto,
		Decor:           cfg.Decor,
		FullTheme:       cfg.FullTheme,
		Snowfall:        cfg.Snowfall,
		DecorActive:     active && cfg.Decor,
		FullThemeActive: active && cfg.FullTheme,
		SnowActive:      active && cfg.Snowfall,
		SeasonKey:       fmt.Sprintf("christmas-%d", local.Year()),
		Greeting:        seasonalGreeting(local),
		EndsAt:          endsAt,
		UpdatedBy:       cfg.UpdatedBy,
		UpdatedAt:       cfg.UpdatedAt,
	}
}

func (a *App) seasonalConfigPath() string {
	if a.store == nil || a.store.dir == "" {
		return ""
	}
	return filepath.Join(a.store.dir, "seasonal.json")
}

func (a *App) loadSeasonalConfig() seasonalConfig {
	cfg := defaultSeasonalConfig()
	path := a.seasonalConfigPath()
	if path == "" {
		return cfg
	}
	seasonalFileMu.Lock()
	raw, err := os.ReadFile(path)
	seasonalFileMu.Unlock()
	if err != nil {
		return cfg
	}
	var saved seasonalConfig
	if json.Unmarshal(raw, &saved) != nil {
		return cfg
	}
	saved.Mode = normalizeSeasonalMode(saved.Mode)
	return saved
}

func (a *App) saveSeasonalConfig(cfg seasonalConfig) error {
	path := a.seasonalConfigPath()
	if path == "" {
		return errors.New("存储目录未初始化")
	}
	seasonalFileMu.Lock()
	defer seasonalFileMu.Unlock()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, append(raw, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func (a *App) seasonalNow() time.Time {
	if a.now != nil {
		return a.now()
	}
	return time.Now()
}

func (a *App) publicSeasonalHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	cfg := a.loadSeasonalConfig()
	writeJSON(w, http.StatusOK, resolveSeasonalConfig(cfg, a.seasonalNow()))
}

func (a *App) adminSeasonalGetHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	cfg := a.loadSeasonalConfig()
	writeJSON(w, http.StatusOK, map[string]any{
		"config": cfg,
		"state":  resolveSeasonalConfig(cfg, a.seasonalNow()),
	})
}

func (a *App) adminSeasonalSaveHTTP(w http.ResponseWriter, r *http.Request) {
	actor, ok := a.requireCommercialAdmin(w, r)
	if !ok {
		return
	}
	var req struct {
		Enabled   bool   `json:"enabled"`
		Mode      string `json:"mode"`
		Decor     *bool  `json:"decor"`
		FullTheme *bool  `json:"fullTheme"`
		Snowfall  *bool  `json:"snowfall"`
	}
	if !decode(w, r, &req) {
		return
	}
	cur := a.loadSeasonalConfig()
	decor := cur.Decor
	if req.Decor != nil {
		decor = *req.Decor
	}
	fullTheme := cur.FullTheme
	if req.FullTheme != nil {
		fullTheme = *req.FullTheme
	}
	snowfall := cur.Snowfall
	if req.Snowfall != nil {
		snowfall = *req.Snowfall
	}
	now := a.seasonalNow().UTC()
	cfg := seasonalConfig{
		Enabled:   req.Enabled,
		Mode:      normalizeSeasonalMode(req.Mode),
		Decor:     decor,
		FullTheme: fullTheme,
		Snowfall:  snowfall,
		UpdatedBy: userDisplay(actor),
		UpdatedAt: now,
	}
	if err := a.saveSeasonalConfig(cfg); err != nil {
		fail(w, http.StatusInternalServerError, "保存圣诞装扮设置失败")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"config": cfg,
		"state":  resolveSeasonalConfig(cfg, now),
	})
}
