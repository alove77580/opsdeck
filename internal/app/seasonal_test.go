// 作者：Lethe；创建日期：2026-12-24。
package app

import (
	"testing"
	"time"
)

func TestResolveSeasonalConfigWindowAndAutoRestore(t *testing.T) {
	cfg := defaultSeasonalConfig()
	if cfg.Enabled || cfg.Mode != seasonalModeAuto || !cfg.Decor || !cfg.FullTheme || !cfg.Snowfall {
		t.Fatalf("unexpected default seasonal config: %+v", cfg)
	}

	dec24 := time.Date(2026, time.December, 24, 10, 0, 0, 0, seasonalCST)
	if state := resolveSeasonalConfig(cfg, dec24); state.Active || state.ExpiredAuto || !state.InWindow {
		t.Fatalf("disabled config should remain inactive on Dec 24: %+v", state)
	}

	cfg.Enabled = true
	if state := resolveSeasonalConfig(cfg, dec24); !state.Active || !state.DecorActive || !state.FullThemeActive || !state.SnowActive || state.ExpiredAuto {
		t.Fatalf("expected active seasonal state on Dec 24: %+v", state)
	}

	dec25Late := time.Date(2026, time.December, 25, 23, 59, 59, 0, seasonalCST)
	if state := resolveSeasonalConfig(cfg, dec25Late); !state.Active || state.ExpiredAuto {
		t.Fatalf("expected active seasonal state at end of Dec 25 CST: %+v", state)
	}

	// 北京时间 12 月 26 日 00:00（对应 UTC 12 月 25 日 16:00）必须自动恢复原皮肤。
	dec26StartUTC := time.Date(2026, time.December, 25, 16, 0, 0, 0, time.UTC)
	if state := resolveSeasonalConfig(cfg, dec26StartUTC); state.Active || !state.ExpiredAuto || state.DecorActive || state.FullThemeActive || state.SnowActive {
		t.Fatalf("expected auto restore at Dec 26 00:00 CST: %+v", state)
	}

	cfg.Mode = seasonalModeAlways
	cfg.Snowfall = false
	if state := resolveSeasonalConfig(cfg, dec26StartUTC); !state.Active || state.ExpiredAuto || !state.DecorActive || !state.FullThemeActive || state.SnowActive {
		t.Fatalf("expected manual always mode active without snowfall: %+v", state)
	}
}

func TestSeasonalConfigPersistence(t *testing.T) {
	a := &App{store: &Store{dir: t.TempDir()}}
	cfg := seasonalConfig{
		Enabled:   true,
		Mode:      seasonalModeAuto,
		Decor:     true,
		FullTheme: false,
		Snowfall:  true,
		UpdatedBy: "admin",
		UpdatedAt: time.Date(2026, time.December, 24, 12, 0, 0, 0, time.UTC),
	}
	if err := a.saveSeasonalConfig(cfg); err != nil {
		t.Fatalf("saveSeasonalConfig failed: %v", err)
	}
	got := a.loadSeasonalConfig()
	if got.Enabled != cfg.Enabled || got.Mode != cfg.Mode || got.Decor != cfg.Decor || got.FullTheme != cfg.FullTheme || got.Snowfall != cfg.Snowfall || got.UpdatedBy != cfg.UpdatedBy {
		t.Fatalf("loaded seasonal config mismatch: got=%+v want=%+v", got, cfg)
	}
}
