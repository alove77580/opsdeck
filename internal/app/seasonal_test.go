// 作者：Lethe；创建日期：2026-12-24（2026-12-26 扩展为多节日主题单元测试）。
package app

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestResolveSeasonalMultiHolidayLeadDaysAndAutoRestore(t *testing.T) {
	cfg := defaultSeasonalConfig()
	if !cfg.Enabled || cfg.Strategy != seasonalStrategyAutoApply || cfg.LeadDays != 3 || !cfg.Decor || !cfg.FullTheme || !cfg.Effects {
		t.Fatalf("unexpected default seasonal config: %+v", cfg)
	}

	// 圣诞节前 4 天（2026-12-21 23:59:59 CST）不应触发
	dec21 := time.Date(2026, time.December, 21, 23, 59, 59, 0, seasonalCST)
	if state := resolveSeasonalConfig(cfg, dec21); state.InWindow || state.Active {
		t.Fatalf("expected inactive on Dec 21 before 3-day lead window: %+v", state)
	}

	// 圣诞节前 3 天（2026-12-22 00:00:00 CST）自动生效
	dec22 := time.Date(2026, time.December, 22, 0, 0, 0, 0, seasonalCST)
	if state := resolveSeasonalConfig(cfg, dec22); !state.Active || state.HolidayID != "christmas" || state.DaysUntil != 3 || state.Phase != "preview" {
		t.Fatalf("expected christmas preview active on Dec 22: %+v", state)
	}

	// 2026-12-26（节后第 1 天）仍保持生效，12-27 00:00 自动恢复
	dec26 := time.Date(2026, time.December, 26, 23, 59, 59, 0, seasonalCST)
	if state := resolveSeasonalConfig(cfg, dec26); !state.Active || state.HolidayID != "christmas" || state.Phase != "hold" {
		t.Fatalf("expected christmas hold active on Dec 26: %+v", state)
	}
	dec27StartUTC := time.Date(2026, time.December, 26, 16, 0, 0, 0, time.UTC)
	if state := resolveSeasonalConfig(cfg, dec27StartUTC); state.Active || !state.ExpiredAuto || state.HolidayID != "" {
		t.Fatalf("expected auto restore on Dec 27 00:00 CST: %+v", state)
	}

	// 跨年元旦前 3 天（2026-12-29 CST -> new_year-2027）
	dec29 := time.Date(2026, time.December, 29, 9, 0, 0, 0, seasonalCST)
	if state := resolveSeasonalConfig(cfg, dec29); !state.Active || state.HolidayID != "new_year" || state.SeasonKey != "new_year-2027" || state.DaysUntil != 3 {
		t.Fatalf("expected cross-year new_year-2027 on Dec 29 2026: %+v", state)
	}

	// 2027 春节正月初一（2027-02-06，紫金山/香港天文台确认），前 3 天（2027-02-03）触发，初七（2027-02-12）仍在窗口，初八恢复
	cnyLead := time.Date(2027, time.February, 3, 0, 0, 0, 0, seasonalCST)
	if state := resolveSeasonalConfig(cfg, cnyLead); !state.Active || state.HolidayID != "spring_festival" || state.DaysUntil != 3 {
		t.Fatalf("expected spring_festival preview on 2027-02-03: %+v", state)
	}
	cnyEnd := time.Date(2027, time.February, 12, 23, 59, 59, 0, seasonalCST)
	if state := resolveSeasonalConfig(cfg, cnyEnd); !state.Active || state.HolidayID != "spring_festival" {
		t.Fatalf("expected spring_festival hold active on 2027-02-12: %+v", state)
	}
	cnyAfter := time.Date(2027, time.February, 13, 0, 0, 0, 0, seasonalCST)
	if state := resolveSeasonalConfig(cfg, cnyAfter); state.Active || state.HolidayID != "" {
		t.Fatalf("expected spring_festival restored on 2027-02-13: %+v", state)
	}

	// 2030 春节（00:08 CST 合朔边界年）为 2030-02-03，正日不应偏到 2030-02-02
	cny2030 := time.Date(2030, time.February, 3, 10, 0, 0, 0, seasonalCST)
	if state := resolveSeasonalConfig(cfg, cny2030); state.HolidayID != "spring_festival" || state.DaysUntil != 0 || state.Phase != "active" {
		t.Fatalf("expected 2030 CNY exact peak on Feb 3: %+v", state)
	}

	// 2031-10-01/02 中秋与国庆距离峰值相同，优先级中秋(95) > 国庆(92)；10-03 中秋结束后国庆接棒至 10-07
	oct1_2031 := time.Date(2031, time.October, 1, 10, 0, 0, 0, seasonalCST)
	if state := resolveSeasonalConfig(cfg, oct1_2031); state.HolidayID != "mid_autumn" {
		t.Fatalf("expected mid_autumn to win tie on 2031-10-01: %+v", state)
	}
	oct3_2031 := time.Date(2031, time.October, 3, 10, 0, 0, 0, seasonalCST)
	if state := resolveSeasonalConfig(cfg, oct3_2031); state.HolidayID != "national_day" {
		t.Fatalf("expected national_day to win on 2031-10-03 after mid_autumn ends: %+v", state)
	}

	// 仅提示策略（prompt_only）：在窗口期内 inWindow=true 但 active=false
	cfg.Strategy = seasonalStrategyPromptOnly
	if state := resolveSeasonalConfig(cfg, dec22); !state.InWindow || state.Active || !state.PromptOnly || state.HolidayID != "christmas" {
		t.Fatalf("expected prompt_only to stay inactive for auto-skin: %+v", state)
	}

	// 禁用特定节日后不再命中
	cfg.Strategy = seasonalStrategyAutoApply
	cfg.DisabledHolidays = []string{"christmas"}
	if state := resolveSeasonalConfig(cfg, dec22); state.Active || state.InWindow || state.HolidayID != "" {
		t.Fatalf("expected disabled christmas not to trigger: %+v", state)
	}

	// 手动常驻模式忽略日期限制
	cfg.Strategy = seasonalStrategyManual
	cfg.ManualHolidayID = "halloween"
	cfg.Effects = false
	if state := resolveSeasonalConfig(cfg, dec27StartUTC); !state.Active || state.HolidayID != "halloween" || !state.DecorActive || !state.FullThemeActive || state.EffectsActive {
		t.Fatalf("expected manual halloween active without effects: %+v", state)
	}
}

func TestSeasonalConfigLegacyMigrationAndPersistence(t *testing.T) {
	dir := t.TempDir()
	a := &App{store: &Store{dir: dir}}

	// 旧版 seasonal.json（enabled=true, mode="always"）应平滑迁移为手动常驻圣诞
	legacy := `{"enabled":true,"mode":"always","decor":true,"fullTheme":false,"snowfall":false,"updatedBy":"admin"}`
	if err := os.WriteFile(filepath.Join(dir, "seasonal.json"), []byte(legacy), 0o600); err != nil {
		t.Fatalf("write legacy seasonal.json failed: %v", err)
	}
	gotLegacy := a.loadSeasonalConfig()
	if !gotLegacy.Enabled || gotLegacy.Strategy != seasonalStrategyManual || gotLegacy.ManualHolidayID != "christmas" || gotLegacy.FullTheme || gotLegacy.Effects {
		t.Fatalf("legacy migration mismatch: %+v", gotLegacy)
	}

	// 保存新版多节日配置并回读
	cfg := seasonalConfig{
		Enabled:          true,
		Strategy:         seasonalStrategyAutoApply,
		Mode:             seasonalModeAuto,
		LeadDays:         3,
		DisabledHolidays: []string{"halloween"},
		Decor:            true,
		FullTheme:        true,
		Snowfall:         false,
		Effects:          false,
		UpdatedBy:        "admin",
		UpdatedAt:        time.Date(2026, time.December, 26, 6, 0, 0, 0, time.UTC),
	}
	if err := a.saveSeasonalConfig(cfg); err != nil {
		t.Fatalf("saveSeasonalConfig failed: %v", err)
	}
	got := a.loadSeasonalConfig()
	if got.Strategy != cfg.Strategy || got.LeadDays != 3 || len(got.DisabledHolidays) != 1 || got.DisabledHolidays[0] != "halloween" || got.Effects {
		t.Fatalf("loaded seasonal config mismatch: got=%+v want=%+v", got, cfg)
	}
}
