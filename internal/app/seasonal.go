// 作者：Lethe；创建日期：2026-12-24（2026-12-26 扩展为多节日主题引擎）。
// 官网多节日主题配置与窗口解析：
// 1. 统一读取内嵌的 holidays/registry.json 与 holidays/lunar_dates.json（与前后端同源）；
// 2. 支持春节、元旦、端午、中秋、国庆、万圣节、圣诞节，统一按北京时间（UTC+8）计算；
// 3. 默认节日前 3 天自动生效（auto_apply），访客侧可随时关闭或切换；兼容旧版 seasonal.json。
package app

import (
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	seasonalModeAuto   = "auto"
	seasonalModeAlways = "always"

	seasonalStrategyAutoApply  = "auto_apply"
	seasonalStrategyPromptOnly = "prompt_only"
	seasonalStrategyManual     = "manual"

	defaultSeasonalLeadDays = 3
)

//go:embed holidays/registry.json
var holidayRegistryRaw []byte

//go:embed holidays/lunar_dates.json
var holidayLunarDatesRaw []byte

var seasonalCST = time.FixedZone("CST", 8*3600)

type holidayGreetings struct {
	Preview string `json:"preview"`
	Eve     string `json:"eve"`
	Active  string `json:"active"`
	Hold    string `json:"hold"`
}

type holidayAssets struct {
	Badge    string `json:"badge"`
	Ornament string `json:"ornament"`
}

type holidayPreview struct {
	LightBg        string `json:"lightBg"`
	LightBar       string `json:"lightBar"`
	LightAccent    string `json:"lightAccent"`
	LightSecondary string `json:"lightSecondary"`
	DarkBg         string `json:"darkBg"`
	DarkBar        string `json:"darkBar"`
	DarkAccent     string `json:"darkAccent"`
	DarkSecondary  string `json:"darkSecondary"`
}

type holidayDefinition struct {
	ID               string           `json:"id"`
	Name             string           `json:"name"`
	ShortName        string           `json:"shortName"`
	ThemeLabel       string           `json:"themeLabel"`
	Category         string           `json:"category"` // cn | intl
	Calendar         string           `json:"calendar"` // solar | lunar
	Month            int              `json:"month"`
	Day              int              `json:"day"`
	DateLabel        string           `json:"dateLabel"`
	LeadDays         int              `json:"leadDays"`
	HoldAfterDays    int              `json:"holdAfterDays"`
	Priority         int              `json:"priority"`
	FxPreset         string           `json:"fxPreset"`
	FxLabel          string           `json:"fxLabel"`
	DecorDesc        string           `json:"decorDesc"`
	ThemeDesc        string           `json:"themeDesc"`
	FxDesc           string           `json:"fxDesc"`
	Assets           holidayAssets    `json:"assets"`
	Greetings        holidayGreetings `json:"greetings"`
	Preview          holidayPreview   `json:"preview"`
	EnabledByDefault bool             `json:"enabledByDefault"`
}

type holidayOccurrence struct {
	Def       holidayDefinition
	Year      int
	SeasonKey string
	Peak      time.Time
	Start     time.Time
	End       time.Time
	DaysUntil int // >0 预热期倒计时，0 节日当日，<0 节后保持期
	Phase     string
	Greeting  string
}

type holidayAdminSummary struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	ThemeLabel string `json:"themeLabel"`
	Category   string `json:"category"`
	DateLabel  string `json:"dateLabel"`
	FxLabel    string `json:"fxLabel"`
	Enabled    bool   `json:"enabled"`
	InWindow   bool   `json:"inWindow"`
	NextDate   string `json:"nextDate"`
	StartsAt   string `json:"startsAt"`
	EndsAt     string `json:"endsAt"`
	DaysUntil  int    `json:"daysUntil"`
}

// seasonalConfig 表示持久化在数据目录 seasonal.json 中的官网节日主题配置。
type seasonalConfig struct {
	Enabled          bool      `json:"enabled"`
	Strategy         string    `json:"strategy"` // auto_apply | prompt_only | manual
	Mode             string    `json:"mode"`     // 兼容旧字段：auto | always
	ManualHolidayID  string    `json:"manualHolidayId,omitempty"`
	LeadDays         int       `json:"leadDays"`
	DisabledHolidays []string  `json:"disabledHolidays,omitempty"`
	Decor            bool      `json:"decor"`
	FullTheme        bool      `json:"fullTheme"`
	Snowfall         bool      `json:"snowfall"`
	Effects          bool      `json:"effects"`
	UpdatedBy        string    `json:"updatedBy,omitempty"`
	UpdatedAt        time.Time `json:"updatedAt,omitempty"`
}

// seasonalResolvedState 表示面向官网前端与管理后台的实时生效状态。
type seasonalResolvedState struct {
	Enabled          bool      `json:"enabled"`
	Strategy         string    `json:"strategy"`
	Mode             string    `json:"mode"`
	LeadDays         int       `json:"leadDays"`
	DisabledHolidays []string  `json:"disabledHolidays"`
	InWindow         bool      `json:"inWindow"`
	Active           bool      `json:"active"`
	AutoApply        bool      `json:"autoApply"`
	PromptOnly       bool      `json:"promptOnly"`
	ExpiredAuto      bool      `json:"expiredAuto"`
	HolidayID        string    `json:"holidayId"`
	HolidayName      string    `json:"holidayName"`
	ThemeLabel       string    `json:"themeLabel"`
	FxPreset         string    `json:"fxPreset"`
	Phase            string    `json:"phase"`
	DaysUntil        int       `json:"daysUntil"`
	Decor            bool      `json:"decor"`
	FullTheme        bool      `json:"fullTheme"`
	Snowfall         bool      `json:"snowfall"`
	Effects          bool      `json:"effects"`
	DecorActive      bool      `json:"decorActive"`
	FullThemeActive  bool      `json:"fullThemeActive"`
	SnowActive       bool      `json:"snowActive"`
	EffectsActive    bool      `json:"effectsActive"`
	SeasonKey        string    `json:"seasonKey"`
	Greeting         string    `json:"greeting"`
	StartsAt         string    `json:"startsAt"`
	EndsAt           string    `json:"endsAt"`
	NextHolidayID    string    `json:"nextHolidayId,omitempty"`
	NextHolidayName  string    `json:"nextHolidayName,omitempty"`
	NextHolidayDate  string    `json:"nextHolidayDate,omitempty"`
	NextDaysUntil    int       `json:"nextDaysUntil,omitempty"`
	UpdatedBy        string    `json:"updatedBy,omitempty"`
	UpdatedAt        time.Time `json:"updatedAt,omitempty"`
}

var (
	seasonalFileMu sync.Mutex

	holidayDataOnce sync.Once
	holidayList     []holidayDefinition
	holidayByID     map[string]holidayDefinition
	lunarDatesMap   map[string]map[string]string
)

func loadHolidayData() {
	holidayDataOnce.Do(func() {
		holidayByID = make(map[string]holidayDefinition)
		_ = json.Unmarshal(holidayRegistryRaw, &holidayList)
		for _, item := range holidayList {
			holidayByID[item.ID] = item
		}
		lunarDatesMap = make(map[string]map[string]string)
		_ = json.Unmarshal(holidayLunarDatesRaw, &lunarDatesMap)
	})
}

func holidayRegistry() []holidayDefinition {
	loadHolidayData()
	return holidayList
}

func findHoliday(id string) (holidayDefinition, bool) {
	loadHolidayData()
	def, ok := holidayByID[strings.TrimSpace(id)]
	return def, ok
}

func isValidHolidayID(id string) bool {
	_, ok := findHoliday(id)
	return ok
}

func defaultSeasonalConfig() seasonalConfig {
	return seasonalConfig{
		Enabled:          true,
		Strategy:         seasonalStrategyAutoApply,
		Mode:             seasonalModeAuto,
		ManualHolidayID:  "",
		LeadDays:         defaultSeasonalLeadDays,
		DisabledHolidays: []string{},
		Decor:            true,
		FullTheme:        true,
		Snowfall:         true,
		Effects:          true,
	}
}

func clampLeadDays(n int) int {
	if n <= 0 {
		return defaultSeasonalLeadDays
	}
	if n > 14 {
		return 14
	}
	return n
}

func normalizeSeasonalStrategy(rawStrategy, rawMode string) string {
	switch strings.ToLower(strings.TrimSpace(rawStrategy)) {
	case seasonalStrategyAutoApply:
		return seasonalStrategyAutoApply
	case seasonalStrategyPromptOnly:
		return seasonalStrategyPromptOnly
	case seasonalStrategyManual:
		return seasonalStrategyManual
	}
	switch strings.ToLower(strings.TrimSpace(rawMode)) {
	case seasonalModeAlways, "christmas", seasonalStrategyManual:
		return seasonalStrategyManual
	case seasonalStrategyPromptOnly:
		return seasonalStrategyPromptOnly
	default:
		return seasonalStrategyAutoApply
	}
}

func normalizeSeasonalMode(strategy string) string {
	if strategy == seasonalStrategyManual {
		return seasonalModeAlways
	}
	return seasonalModeAuto
}

func normalizeDisabledHolidays(raw []string) []string {
	if len(raw) == 0 {
		return []string{}
	}
	seen := make(map[string]bool, len(raw))
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		id := strings.TrimSpace(item)
		if !isValidHolidayID(id) || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	sort.Strings(out)
	return out
}

func disabledSet(list []string) map[string]bool {
	m := make(map[string]bool, len(list))
	for _, id := range list {
		m[id] = true
	}
	return m
}

func holidayPeakDate(def holidayDefinition, year int) (time.Time, bool) {
	if def.Calendar == "solar" {
		return time.Date(year, time.Month(def.Month), def.Day, 0, 0, 0, 0, seasonalCST), true
	}
	loadHolidayData()
	byHoliday, ok := lunarDatesMap[strconv.Itoa(year)]
	if !ok {
		return time.Time{}, false
	}
	dateStr, ok := byHoliday[def.ID]
	if !ok || dateStr == "" {
		return time.Time{}, false
	}
	parsed, err := time.ParseInLocation("2006-01-02", dateStr, seasonalCST)
	if err != nil {
		return time.Time{}, false
	}
	return parsed, true
}

func formatHolidayGreeting(def holidayDefinition, daysUntil int) string {
	switch {
	case daysUntil > 1:
		return strings.ReplaceAll(def.Greetings.Preview, "{days}", strconv.Itoa(daysUntil))
	case daysUntil == 1:
		if def.Greetings.Eve != "" {
			return def.Greetings.Eve
		}
		return strings.ReplaceAll(def.Greetings.Preview, "{days}", "1")
	case daysUntil == 0:
		return def.Greetings.Active
	default:
		if def.Greetings.Hold != "" {
			return def.Greetings.Hold
		}
		return def.Greetings.Active
	}
}

func occurrenceForYear(def holidayDefinition, year int, now time.Time, leadDaysOverride int) (holidayOccurrence, bool) {
	peak, ok := holidayPeakDate(def, year)
	if !ok {
		return holidayOccurrence{}, false
	}
	lead := def.LeadDays
	if leadDaysOverride > 0 {
		lead = leadDaysOverride
	}
	if lead < 0 {
		lead = 0
	}
	holdAfter := def.HoldAfterDays
	if holdAfter < 0 {
		holdAfter = 0
	}
	start := peak.AddDate(0, 0, -lead)
	endDay := peak.AddDate(0, 0, holdAfter)
	end := time.Date(endDay.Year(), endDay.Month(), endDay.Day(), 23, 59, 59, 0, seasonalCST)

	local := now.In(seasonalCST)
	today := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, seasonalCST)
	daysUntil := int(peak.Sub(today).Hours() / 24)
	if peak.Sub(today) > 0 && peak.Sub(today)% (24*time.Hour) != 0 {
		daysUntil++
	}

	phase := "preview"
	switch {
	case daysUntil > 1:
		phase = "preview"
	case daysUntil == 1:
		phase = "eve"
	case daysUntil == 0:
		phase = "active"
	default:
		phase = "hold"
	}

	return holidayOccurrence{
		Def:       def,
		Year:      year,
		SeasonKey: fmt.Sprintf("%s-%d", def.ID, year),
		Peak:      peak,
		Start:     start,
		End:       end,
		DaysUntil: daysUntil,
		Phase:     phase,
		Greeting:  formatHolidayGreeting(def, daysUntil),
	}, true
}

func absInt(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

func resolveActiveHoliday(now time.Time, disabled map[string]bool, leadDaysOverride int) *holidayOccurrence {
	local := now.In(seasonalCST)
	var best *holidayOccurrence
	bestOrder := 0
	for order, def := range holidayRegistry() {
		if disabled[def.ID] {
			continue
		}
		for _, yr := range []int{local.Year() - 1, local.Year(), local.Year() + 1} {
			occ, ok := occurrenceForYear(def, yr, local, leadDaysOverride)
			if !ok {
				continue
			}
			if local.Before(occ.Start) || local.After(occ.End) {
				continue
			}
			if best == nil {
				copyOcc := occ
				best = &copyOcc
				bestOrder = order
				continue
			}
			curDist := absInt(occ.DaysUntil)
			bestDist := absInt(best.DaysUntil)
			if curDist < bestDist ||
				(curDist == bestDist && occ.Def.Priority > best.Def.Priority) ||
				(curDist == bestDist && occ.Def.Priority == best.Def.Priority && order < bestOrder) {
				copyOcc := occ
				best = &copyOcc
				bestOrder = order
			}
		}
	}
	return best
}

func nextHolidayOccurrence(def holidayDefinition, now time.Time, leadDaysOverride int) (holidayOccurrence, bool) {
	local := now.In(seasonalCST)
	for _, yr := range []int{local.Year() - 1, local.Year(), local.Year() + 1} {
		occ, ok := occurrenceForYear(def, yr, local, leadDaysOverride)
		if !ok {
			continue
		}
		if !local.After(occ.End) {
			return occ, true
		}
	}
	return holidayOccurrence{}, false
}

func resolveNextUpcoming(now time.Time, disabled map[string]bool, leadDaysOverride int) *holidayOccurrence {
	var best *holidayOccurrence
	for _, def := range holidayRegistry() {
		if disabled[def.ID] {
			continue
		}
		occ, ok := nextHolidayOccurrence(def, now, leadDaysOverride)
		if !ok {
			continue
		}
		if best == nil || occ.Start.Before(best.Start) {
			copyOcc := occ
			best = &copyOcc
		}
	}
	return best
}

func buildHolidayAdminSummaries(cfg seasonalConfig, now time.Time) []holidayAdminSummary {
	local := now.In(seasonalCST)
	disabled := disabledSet(cfg.DisabledHolidays)
	lead := clampLeadDays(cfg.LeadDays)
	out := make([]holidayAdminSummary, 0, len(holidayRegistry()))
	for _, def := range holidayRegistry() {
		s := holidayAdminSummary{
			ID:         def.ID,
			Name:       def.Name,
			ThemeLabel: def.ThemeLabel,
			Category:   def.Category,
			DateLabel:  def.DateLabel,
			FxLabel:    def.FxLabel,
			Enabled:    !disabled[def.ID],
		}
		if occ, ok := nextHolidayOccurrence(def, local, lead); ok {
			s.NextDate = occ.Peak.Format("2006-01-02")
			s.StartsAt = occ.Start.Format(time.RFC3339)
			s.EndsAt = occ.End.Format(time.RFC3339)
			s.DaysUntil = occ.DaysUntil
			s.InWindow = !local.Before(occ.Start) && !local.After(occ.End)
		}
		out = append(out, s)
	}
	return out
}

func resolveSeasonalConfig(cfg seasonalConfig, now time.Time) seasonalResolvedState {
	local := now.In(seasonalCST)
	strategy := normalizeSeasonalStrategy(cfg.Strategy, cfg.Mode)
	mode := normalizeSeasonalMode(strategy)
	lead := clampLeadDays(cfg.LeadDays)
	disabled := normalizeDisabledHolidays(cfg.DisabledHolidays)
	effects := cfg.Effects

	state := seasonalResolvedState{
		Enabled:          cfg.Enabled,
		Strategy:         strategy,
		Mode:             mode,
		LeadDays:         lead,
		DisabledHolidays: disabled,
		Decor:            cfg.Decor,
		FullTheme:        cfg.FullTheme,
		Snowfall:         effects,
		Effects:          effects,
		UpdatedBy:        cfg.UpdatedBy,
		UpdatedAt:        cfg.UpdatedAt,
	}

	if strategy == seasonalStrategyManual {
		targetID := strings.TrimSpace(cfg.ManualHolidayID)
		def, ok := findHoliday(targetID)
		if !ok {
			def, ok = findHoliday("christmas")
		}
		if ok {
			occ, hasOcc := nextHolidayOccurrence(def, local, lead)
			state.HolidayID = def.ID
			state.HolidayName = def.Name
			state.ThemeLabel = def.ThemeLabel
			state.FxPreset = def.FxPreset
			state.Phase = "manual"
			state.SeasonKey = fmt.Sprintf("%s-%d", def.ID, local.Year())
			state.Greeting = def.Greetings.Active
			if hasOcc {
				state.StartsAt = occ.Start.Format(time.RFC3339)
				state.EndsAt = occ.End.Format(time.RFC3339)
				state.DaysUntil = occ.DaysUntil
				state.InWindow = !local.Before(occ.Start) && !local.After(occ.End)
			}
		}
		state.Active = cfg.Enabled && state.HolidayID != ""
		state.AutoApply = false
		state.PromptOnly = false
		state.ExpiredAuto = false
	} else {
		occ := resolveActiveHoliday(local, disabledSet(disabled), lead)
		if occ != nil {
			state.InWindow = true
			state.HolidayID = occ.Def.ID
			state.HolidayName = occ.Def.Name
			state.ThemeLabel = occ.Def.ThemeLabel
			state.FxPreset = occ.Def.FxPreset
			state.Phase = occ.Phase
			state.DaysUntil = occ.DaysUntil
			state.SeasonKey = occ.SeasonKey
			state.Greeting = occ.Greeting
			state.StartsAt = occ.Start.Format(time.RFC3339)
			state.EndsAt = occ.End.Format(time.RFC3339)
		} else if next := resolveNextUpcoming(local, disabledSet(disabled), lead); next != nil {
			state.NextHolidayID = next.Def.ID
			state.NextHolidayName = next.Def.Name
			state.NextHolidayDate = next.Peak.Format("2006-01-02")
			state.NextDaysUntil = next.DaysUntil
		}
		state.AutoApply = strategy == seasonalStrategyAutoApply
		state.PromptOnly = strategy == seasonalStrategyPromptOnly
		// 节期内由管理员开启且策略为 auto_apply 时直接全站换肤；prompt_only 则交由访客自行确认。
		state.Active = cfg.Enabled && occ != nil && strategy == seasonalStrategyAutoApply
		state.ExpiredAuto = cfg.Enabled && occ == nil
	}

	state.DecorActive = state.Active && cfg.Decor
	state.FullThemeActive = state.Active && cfg.FullTheme
	state.SnowActive = state.Active && effects
	state.EffectsActive = state.Active && effects
	return state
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
	var saved struct {
		Enabled          *bool    `json:"enabled"`
		Strategy         string   `json:"strategy"`
		Mode             string   `json:"mode"`
		ManualHolidayID  string   `json:"manualHolidayId"`
		LeadDays         *int     `json:"leadDays"`
		DisabledHolidays []string `json:"disabledHolidays"`
		Decor            *bool    `json:"decor"`
		FullTheme        *bool    `json:"fullTheme"`
		Snowfall         *bool    `json:"snowfall"`
		Effects          *bool    `json:"effects"`
		UpdatedBy        string   `json:"updatedBy"`
		UpdatedAt        time.Time `json:"updatedAt"`
	}
	if json.Unmarshal(raw, &saved) != nil {
		return cfg
	}
	if saved.Enabled != nil {
		cfg.Enabled = *saved.Enabled
	}
	cfg.Strategy = normalizeSeasonalStrategy(saved.Strategy, saved.Mode)
	cfg.Mode = normalizeSeasonalMode(cfg.Strategy)
	if cfg.Strategy == seasonalStrategyManual {
		if isValidHolidayID(saved.ManualHolidayID) {
			cfg.ManualHolidayID = strings.TrimSpace(saved.ManualHolidayID)
		} else {
			cfg.ManualHolidayID = "christmas"
		}
	} else if isValidHolidayID(saved.ManualHolidayID) {
		cfg.ManualHolidayID = strings.TrimSpace(saved.ManualHolidayID)
	}
	if saved.LeadDays != nil {
		cfg.LeadDays = clampLeadDays(*saved.LeadDays)
	}
	cfg.DisabledHolidays = normalizeDisabledHolidays(saved.DisabledHolidays)
	if saved.Decor != nil {
		cfg.Decor = *saved.Decor
	}
	if saved.FullTheme != nil {
		cfg.FullTheme = *saved.FullTheme
	}
	if saved.Effects != nil {
		cfg.Effects = *saved.Effects
		cfg.Snowfall = *saved.Effects
	} else if saved.Snowfall != nil {
		cfg.Effects = *saved.Snowfall
		cfg.Snowfall = *saved.Snowfall
	}
	cfg.UpdatedBy = saved.UpdatedBy
	cfg.UpdatedAt = saved.UpdatedAt
	return cfg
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
	now := a.seasonalNow()
	writeJSON(w, http.StatusOK, map[string]any{
		"config":   cfg,
		"state":    resolveSeasonalConfig(cfg, now),
		"holidays": buildHolidayAdminSummaries(cfg, now),
	})
}

func (a *App) adminSeasonalSaveHTTP(w http.ResponseWriter, r *http.Request) {
	actor, ok := a.requireCommercialAdmin(w, r)
	if !ok {
		return
	}
	var req struct {
		Enabled          bool      `json:"enabled"`
		Strategy         string    `json:"strategy"`
		Mode             string    `json:"mode"`
		ManualHolidayID  string    `json:"manualHolidayId"`
		LeadDays         *int      `json:"leadDays"`
		DisabledHolidays *[]string `json:"disabledHolidays"`
		Decor            *bool     `json:"decor"`
		FullTheme        *bool     `json:"fullTheme"`
		Snowfall         *bool     `json:"snowfall"`
		Effects          *bool     `json:"effects"`
	}
	if !decode(w, r, &req) {
		return
	}
	cur := a.loadSeasonalConfig()
	strategy := normalizeSeasonalStrategy(req.Strategy, req.Mode)
	manualID := strings.TrimSpace(req.ManualHolidayID)
	if strategy == seasonalStrategyManual && !isValidHolidayID(manualID) {
		manualID = "christmas"
	} else if manualID != "" && !isValidHolidayID(manualID) {
		fail(w, http.StatusBadRequest, "不支持的节日主题标识")
		return
	}
	leadDays := cur.LeadDays
	if req.LeadDays != nil {
		leadDays = clampLeadDays(*req.LeadDays)
	}
	disabled := cur.DisabledHolidays
	if req.DisabledHolidays != nil {
		disabled = normalizeDisabledHolidays(*req.DisabledHolidays)
	}
	decor := cur.Decor
	if req.Decor != nil {
		decor = *req.Decor
	}
	fullTheme := cur.FullTheme
	if req.FullTheme != nil {
		fullTheme = *req.FullTheme
	}
	effects := cur.Effects
	if req.Effects != nil {
		effects = *req.Effects
	} else if req.Snowfall != nil {
		effects = *req.Snowfall
	}
	now := a.seasonalNow().UTC()
	cfg := seasonalConfig{
		Enabled:          req.Enabled,
		Strategy:         strategy,
		Mode:             normalizeSeasonalMode(strategy),
		ManualHolidayID:  manualID,
		LeadDays:         leadDays,
		DisabledHolidays: disabled,
		Decor:            decor,
		FullTheme:        fullTheme,
		Snowfall:         effects,
		Effects:          effects,
		UpdatedBy:        userDisplay(actor),
		UpdatedAt:        now,
	}
	if err := a.saveSeasonalConfig(cfg); err != nil {
		fail(w, http.StatusInternalServerError, "保存节日主题设置失败")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"config":   cfg,
		"state":    resolveSeasonalConfig(cfg, now),
		"holidays": buildHolidayAdminSummaries(cfg, now),
	})
}
