package app

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
)

const (
	pluginSaveSmallCap       = 1 << 20 // 1 MiB for arcade_state / profile
	pluginSaveLargeCap       = 8 << 20 // 8 MiB for other slots (e.g. pack_save_*)
	pluginSaveGzipThreshold  = 4096    // compress UTF-8 JSON payloads larger than 4 KiB
	pluginSaveBodyHeadroom   = 512 << 10
)

var (
	pluginSavePluginIDRe = regexp.MustCompile(`^[a-zA-Z0-9._-]{1,80}$`)
	pluginSaveSlotRe     = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)
)

type pluginSaveMeta struct {
	Slot              string `json:"slot"`
	Revision          int64  `json:"revision"`
	RawBytes          int    `json:"rawBytes"`
	SHA256            string `json:"sha256"`
	MigratedFromLocal bool   `json:"migratedFromLocal"`
	UpdatedAt         int64  `json:"updatedAt"`
}

func (a *App) registerPluginSaves(m *http.ServeMux) {
	rt := func(pattern string, h http.HandlerFunc) {
		a.route(m, pattern, "", func(w http.ResponseWriter, r *http.Request) {
			if isCloudMode() {
				fail(w, 404, "官网云端暂未启用摸鱼云存档")
				return
			}
			h(w, r)
		})
	}
	rt("GET /api/plugin-saves/{pluginId}", a.pluginSavesListHTTP)
	rt("GET /api/plugin-saves/{pluginId}/{slot}", a.pluginSaveGetHTTP)
	rt("PUT /api/plugin-saves/{pluginId}/{slot}", a.pluginSavePutHTTP)
	rt("DELETE /api/plugin-saves/{pluginId}/{slot}", a.pluginSaveDeleteHTTP)
}

func pluginSaveMaxBytes(slot string) int {
	if slot == "arcade_state" || slot == "profile" {
		return pluginSaveSmallCap
	}
	return pluginSaveLargeCap
}

func encodePluginSavePayload(raw []byte) (encoding, payload string, err error) {
	if len(raw) <= pluginSaveGzipThreshold {
		return "identity", string(raw), nil
	}
	var buf bytes.Buffer
	gw := gzip.NewWriter(&buf)
	if _, err := gw.Write(raw); err != nil {
		_ = gw.Close()
		return "", "", err
	}
	if err := gw.Close(); err != nil {
		return "", "", err
	}
	return "gzip", base64.StdEncoding.EncodeToString(buf.Bytes()), nil
}

func decodePluginSavePayload(encoding, payload string, maxBytes int) ([]byte, error) {
	if encoding != "gzip" {
		return []byte(payload), nil
	}
	compressed, err := base64.StdEncoding.DecodeString(payload)
	if err != nil {
		return nil, err
	}
	gr, err := gzip.NewReader(bytes.NewReader(compressed))
	if err != nil {
		return nil, err
	}
	defer gr.Close()
	data, err := io.ReadAll(io.LimitReader(gr, int64(maxBytes)+1))
	if err != nil {
		return nil, err
	}
	if len(data) > maxBytes {
		return nil, fmt.Errorf("存档解压体积超出上限")
	}
	return data, nil
}

func setPluginSaveETag(w http.ResponseWriter, revision int64) {
	w.Header().Set("ETag", fmt.Sprintf(`"rev-%d"`, revision))
}

func (a *App) pluginSavesListHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	pluginID := r.PathValue("pluginId")
	if !pluginSavePluginIDRe.MatchString(pluginID) {
		fail(w, 400, "插件标识无效")
		return
	}
	rows, err := a.collab.db.QueryContext(r.Context(), `
		SELECT slot, revision, raw_bytes, sha256, migrated_from_local, updated_at
		FROM plugin_saves
		WHERE user_id = ? AND plugin_id = ?
		ORDER BY updated_at DESC, slot ASC`, u.ID, pluginID)
	if err != nil {
		failErr(w, err)
		return
	}
	defer rows.Close()

	saves := make([]pluginSaveMeta, 0)
	for rows.Next() {
		var item pluginSaveMeta
		var migrated int
		if err := rows.Scan(&item.Slot, &item.Revision, &item.RawBytes, &item.SHA256, &migrated, &item.UpdatedAt); err != nil {
			failErr(w, err)
			return
		}
		item.MigratedFromLocal = migrated != 0
		saves = append(saves, item)
	}
	if err := rows.Err(); err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"saves": saves})
}

func (a *App) pluginSaveGetHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	pluginID := r.PathValue("pluginId")
	slot := r.PathValue("slot")
	if !pluginSavePluginIDRe.MatchString(pluginID) || !pluginSaveSlotRe.MatchString(slot) {
		fail(w, 400, "插件标识或存档槽位无效")
		return
	}

	var encoding, payload, sum string
	var rawBytes, migrated int
	var revision, updatedAt int64
	err := a.collab.db.QueryRowContext(r.Context(), `
		SELECT encoding, payload_text, raw_bytes, sha256, revision, migrated_from_local, updated_at
		FROM plugin_saves
		WHERE user_id = ? AND plugin_id = ? AND slot = ?`, u.ID, pluginID, slot).
		Scan(&encoding, &payload, &rawBytes, &sum, &revision, &migrated, &updatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 404, "存档不存在")
		return
	}
	if err != nil {
		failErr(w, err)
		return
	}

	raw, err := decodePluginSavePayload(encoding, payload, pluginSaveMaxBytes(slot))
	if err != nil {
		failErr(w, err)
		return
	}
	if !json.Valid(raw) {
		fail(w, 500, "存档数据已损坏")
		return
	}

	setPluginSaveETag(w, revision)
	writeJSON(w, 200, map[string]any{
		"slot":              slot,
		"data":              json.RawMessage(raw),
		"revision":          revision,
		"rawBytes":          rawBytes,
		"sha256":            sum,
		"migratedFromLocal": migrated != 0,
		"updatedAt":         updatedAt,
	})
}

func (a *App) pluginSavePutHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	pluginID := r.PathValue("pluginId")
	slot := r.PathValue("slot")
	if !pluginSavePluginIDRe.MatchString(pluginID) || !pluginSaveSlotRe.MatchString(slot) {
		fail(w, 400, "插件标识或存档槽位无效")
		return
	}

	maxRaw := pluginSaveMaxBytes(slot)
	r.Body = http.MaxBytesReader(w, r.Body, int64(maxRaw)+pluginSaveBodyHeadroom)
	var in struct {
		Data              *json.RawMessage `json:"data"`
		ExpectedRevision  *int64           `json:"expectedRevision"`
		MigratedFromLocal bool             `json:"migratedFromLocal"`
	}
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(&in); err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			fail(w, 413, "存档数据超出大小限制")
			return
		}
		fail(w, 400, "请求参数无效")
		return
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		fail(w, 400, "请求只能包含一个 JSON 对象")
		return
	}
	if in.Data == nil {
		fail(w, 400, "缺少存档数据字段 data")
		return
	}
	if in.ExpectedRevision != nil && *in.ExpectedRevision < 0 {
		fail(w, 400, "expectedRevision 不能为负数")
		return
	}

	var compacted bytes.Buffer
	if err := json.Compact(&compacted, *in.Data); err != nil {
		fail(w, 400, "存档 data 不是有效的 JSON")
		return
	}
	raw := compacted.Bytes()
	if len(raw) > maxRaw {
		fail(w, 413, "存档数据超出大小限制")
		return
	}

	digest := sha256.Sum256(raw)
	sumHex := hex.EncodeToString(digest[:])
	encoding, payload, err := encodePluginSavePayload(raw)
	if err != nil {
		failErr(w, err)
		return
	}

	nowMS := ms(a.now())
	var (
		conflict   bool
		curRev     int64
		curUpdated int64
		curSha     string
		newRev     int64
		migrated   int
	)
	err = a.collab.write(r.Context(), func(tx *sql.Tx) error {
		var existingMigrated int
		qErr := tx.QueryRowContext(r.Context(), `
			SELECT revision, updated_at, sha256, migrated_from_local
			FROM plugin_saves
			WHERE user_id = ? AND plugin_id = ? AND slot = ?`, u.ID, pluginID, slot).
			Scan(&curRev, &curUpdated, &curSha, &existingMigrated)
		exists := true
		if errors.Is(qErr, sql.ErrNoRows) {
			exists = false
			curRev = 0
		} else if qErr != nil {
			return qErr
		}

		if in.ExpectedRevision != nil && *in.ExpectedRevision != curRev {
			conflict = true
			return nil
		}

		newRev = curRev + 1
		if !exists && in.MigratedFromLocal {
			migrated = 1
		} else {
			migrated = existingMigrated
		}

		_, err := tx.ExecContext(r.Context(), `
			INSERT INTO plugin_saves(
				user_id, plugin_id, slot, encoding, payload_text, raw_bytes, sha256, revision, migrated_from_local, updated_at
			) VALUES(?,?,?,?,?,?,?,?,?,?)
			ON CONFLICT(user_id, plugin_id, slot) DO UPDATE SET
				encoding = excluded.encoding,
				payload_text = excluded.payload_text,
				raw_bytes = excluded.raw_bytes,
				sha256 = excluded.sha256,
				revision = excluded.revision,
				updated_at = excluded.updated_at`,
			u.ID, pluginID, slot, encoding, payload, len(raw), sumHex, newRev, migrated, nowMS)
		return err
	})
	if err != nil {
		failErr(w, err)
		return
	}
	if conflict {
		writeJSON(w, 409, map[string]any{
			"error":            "存档版本冲突",
			"currentRevision":  curRev,
			"currentUpdatedAt": curUpdated,
			"currentSha256":    curSha,
		})
		return
	}

	setPluginSaveETag(w, newRev)
	writeJSON(w, 200, pluginSaveMeta{
		Slot:              slot,
		Revision:          newRev,
		RawBytes:          len(raw),
		SHA256:            sumHex,
		MigratedFromLocal: migrated != 0,
		UpdatedAt:         nowMS,
	})
}

func (a *App) pluginSaveDeleteHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	pluginID := r.PathValue("pluginId")
	slot := r.PathValue("slot")
	if !pluginSavePluginIDRe.MatchString(pluginID) || !pluginSaveSlotRe.MatchString(slot) {
		fail(w, 400, "插件标识或存档槽位无效")
		return
	}
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(r.Context(), `
			DELETE FROM plugin_saves
			WHERE user_id = ? AND plugin_id = ? AND slot = ?`, u.ID, pluginID, slot)
		return err
	})
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}
