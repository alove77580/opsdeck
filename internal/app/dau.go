// 作者：Lethe；创建日期：2026-12-19。
package app

import (
	"encoding/json"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

var dauTimezone = time.FixedZone("CST", 8*3600)

// 实例之间仅共享状态索引锁，日活集合和文件写入使用各自的锁。
var dauStates = struct {
	sync.Mutex
	apps map[*App]*dauState
}{apps: make(map[*App]*dauState)}

type dauDay struct {
	Users        map[string]struct{} `json:"users"`        // 当日活跃用户集合
	WebUsers     map[string]struct{} `json:"webUsers"`     // 当日网页端活跃用户集合
	DesktopUsers map[string]struct{} `json:"desktopUsers"` // 当日桌面端活跃用户集合
}

type dauState struct {
	mu   sync.Mutex
	days map[string]*dauDay
	day  string // 上次清理时的中国自然日
}

type dauStoreFile struct {
	Days map[string]*dauDay `json:"days"`
}

type dauSeriesPoint struct {
	Date    string `json:"date"`
	DAU     int    `json:"dau"`
	Web     int    `json:"web"`
	Desktop int    `json:"desktop"`
}

type dauSummary struct {
	Today        int     `json:"today"`
	Yesterday    int     `json:"yesterday"`
	Avg7         float64 `json:"avg7"`
	Avg30        float64 `json:"avg30"`
	Peak         int     `json:"peak"`
	PeakDate     string  `json:"peakDate"`
	TotalUnique  int     `json:"totalUnique"`
	TodayDesktop int     `json:"todayDesktop"`
	TodayWeb     int     `json:"todayWeb"`
}

type dauResponse struct {
	Days     int              `json:"days"`
	Timezone string           `json:"timezone"`
	Summary  dauSummary       `json:"summary"`
	Series   []dauSeriesPoint `json:"series"`
}

func (a *App) dauState() *dauState {
	dauStates.Lock()
	defer dauStates.Unlock()
	if s := dauStates.apps[a]; s != nil {
		return s
	}
	s := &dauState{days: make(map[string]*dauDay)}
	if a.store != nil {
		raw, err := os.ReadFile(filepath.Join(a.store.dir, "dau-stats.json"))
		if err == nil {
			var file dauStoreFile
			if err = json.Unmarshal(raw, &file); err == nil && file.Days != nil {
				s.days = file.Days
			}
		}
		if err != nil && !os.IsNotExist(err) {
			log.Printf("日活统计读取失败：%v", err)
		}
	}
	dauStates.apps[a] = s
	return s
}

// pruneLocked 每个自然日只扫描一次，保留今日在内的最近 180 天。
func (s *dauState) pruneLocked(now time.Time) bool {
	today := now.Format(time.DateOnly)
	if s.day == today {
		return false
	}
	s.day = today
	cutoff := now.AddDate(0, 0, -179).Format(time.DateOnly)
	changed := false
	for date, day := range s.days {
		_, err := time.Parse(time.DateOnly, date)
		if err != nil || date < cutoff || date > today || day == nil {
			delete(s.days, date)
			changed = true
		}
	}
	return changed
}

func (a *App) persistDAULocked(s *dauState) {
	if a.store == nil {
		return
	}
	if err := writeDistributionJSON(filepath.Join(a.store.dir, "dau-stats.json"), dauStoreFile{Days: s.days}); err != nil {
		// 统计失败不影响鉴权，后续新增活跃事件会再次保存完整集合。
		log.Printf("日活统计保存失败：%v", err)
	}
}

// recordDAU 仅在身份确认后调用，同用户同日同端命中内存即返回。
func (a *App) recordDAU(r *http.Request, userID string) {
	if userID == "" {
		return
	}
	now := a.sessionNow().In(dauTimezone)
	date := now.Format(time.DateOnly)
	desktop := strings.Contains(r.UserAgent(), "OpsDeckDesktop/") || strings.EqualFold(r.Header.Get("X-OpsDeck-Client"), "desktop")
	s := a.dauState()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneLocked(now)
	day := s.days[date]
	if day == nil {
		day = &dauDay{}
		s.days[date] = day
	}
	users := day.WebUsers
	if desktop {
		users = day.DesktopUsers
	}
	if _, exists := users[userID]; exists {
		return
	}
	if day.Users == nil {
		day.Users = make(map[string]struct{})
	}
	if users == nil {
		users = make(map[string]struct{})
		if desktop {
			day.DesktopUsers = users
		} else {
			day.WebUsers = users
		}
	}
	day.Users[userID] = struct{}{}
	users[userID] = struct{}{}
	a.persistDAULocked(s)
}

func (a *App) registerDAU(m *http.ServeMux) {
	m.HandleFunc("GET /api/admin/commercial/dau", a.adminDAUHTTP)
}

func (a *App) adminDAUHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	days, _ := strconv.Atoi(r.URL.Query().Get("days"))
	if days != 7 && days != 30 && days != 90 {
		days = 30
	}
	writeJSON(w, http.StatusOK, a.dauSnapshot(days))
}

// dauSnapshot 的均值固定包含缺失日期的零值，峰值并列时采用窗口内最早日期。
func (a *App) dauSnapshot(days int) dauResponse {
	now := a.sessionNow().In(dauTimezone)
	s := a.dauState()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.pruneLocked(now) {
		a.persistDAULocked(s)
	}
	out := dauResponse{Days: days, Timezone: "Asia/Shanghai", Series: make([]dauSeriesPoint, 0, days)}
	point := func(date string) dauSeriesPoint {
		p := dauSeriesPoint{Date: date}
		if day := s.days[date]; day != nil {
			p.DAU, p.Web, p.Desktop = len(day.Users), len(day.WebUsers), len(day.DesktopUsers)
		}
		return p
	}
	today := point(now.Format(time.DateOnly))
	out.Summary.Today, out.Summary.TodayWeb, out.Summary.TodayDesktop = today.DAU, today.Web, today.Desktop
	out.Summary.Yesterday = point(now.AddDate(0, 0, -1).Format(time.DateOnly)).DAU
	for i := 0; i < 30; i++ {
		count := float64(point(now.AddDate(0, 0, -i).Format(time.DateOnly)).DAU)
		out.Summary.Avg30 += count
		if i < 7 {
			out.Summary.Avg7 += count
		}
	}
	out.Summary.Avg7 /= 7
	out.Summary.Avg30 /= 30
	unique := make(map[string]struct{})
	for i := days - 1; i >= 0; i-- {
		date := now.AddDate(0, 0, -i).Format(time.DateOnly)
		p := point(date)
		out.Series = append(out.Series, p)
		if p.DAU > out.Summary.Peak {
			out.Summary.Peak, out.Summary.PeakDate = p.DAU, date
		}
		if day := s.days[date]; day != nil {
			for id := range day.Users {
				unique[id] = struct{}{}
			}
		}
	}
	out.Summary.TotalUnique = len(unique)
	return out
}
