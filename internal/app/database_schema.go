// 作者：Lethe；创建日期：2026-11-02。
package app

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type tableStructure struct {
	Exists      bool             `json:"exists"`
	Columns     []databaseColumn `json:"columns"`
	Indexes     []string         `json:"indexes"`
	Constraints []string         `json:"constraints"`
	Comment     string           `json:"comment"`
	CreateSQL   string           `json:"createSql"`
	Fingerprint string           `json:"fingerprint"`
}

func readTableStructure(ctx context.Context, db *sql.DB, item DatabaseConnection, schema, table string) (tableStructure, error) {
	result := tableStructure{Columns: []databaseColumn{}, Indexes: []string{}, Constraints: []string{}}
	qualified, err := databaseTableName(schema, table, item.Driver)
	if err != nil {
		return result, err
	}
	var exists int
	var query string
	switch item.Driver {
	case "mysql":
		query = `SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=? AND table_name=? AND table_type='BASE TABLE'`
	case "postgresql":
		query = `SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=$1 AND table_name=$2 AND table_type='BASE TABLE'`
	case "dm8":
		query = `SELECT COUNT(*) FROM ALL_TABLES WHERE OWNER=:1 AND TABLE_NAME=:2`
	default:
		return result, errors.New("不支持的数据库类型")
	}
	if err = db.QueryRowContext(ctx, query, schema, table).Scan(&exists); err != nil {
		return result, err
	}
	result.Exists = exists > 0
	if result.Exists {
		result.Columns, err = databaseColumns(ctx, db, item, schema, table)
		if err != nil {
			return result, err
		}
		var indexes, constraints string
		switch item.Driver {
		case "mysql":
			if err = db.QueryRowContext(ctx, `SELECT COALESCE(TABLE_COMMENT,'') FROM information_schema.tables WHERE TABLE_SCHEMA=? AND TABLE_NAME=?`, schema, table).Scan(&result.Comment); err != nil {
				return result, err
			}
			indexes = `SELECT CONCAT(index_name, ' · ', GROUP_CONCAT(column_name ORDER BY seq_in_index SEPARATOR ', '), CASE WHEN non_unique=0 THEN ' · UNIQUE' ELSE '' END) FROM information_schema.statistics WHERE table_schema=? AND table_name=? GROUP BY index_name, non_unique ORDER BY index_name`
			constraints = `SELECT CONCAT(constraint_name, ' · ', constraint_type) FROM information_schema.table_constraints WHERE table_schema=? AND table_name=? ORDER BY constraint_name`
			var name string
			if err = db.QueryRowContext(ctx, "SHOW CREATE TABLE "+qualified).Scan(&name, &result.CreateSQL); err != nil {
				return result, err
			}
		case "postgresql":
			if err = db.QueryRowContext(ctx, `SELECT COALESCE(obj_description(t.oid,'pg_class'),'') FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname=$1 AND t.relname=$2`, schema, table).Scan(&result.Comment); err != nil {
				return result, err
			}
			indexes = `SELECT indexdef FROM pg_indexes WHERE schemaname=$1 AND tablename=$2 ORDER BY indexname`
			constraints = `SELECT c.conname || ' · ' || pg_get_constraintdef(c.oid) FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname=$1 AND t.relname=$2 ORDER BY c.conname`
			rows, e := db.QueryContext(ctx, `SELECT a.attname, pg_catalog.format_type(a.atttypid,a.atttypmod) FROM pg_attribute a JOIN pg_class t ON t.oid=a.attrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname=$1 AND t.relname=$2 AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`, schema, table)
			if e != nil {
				return result, e
			}
			types := map[string]string{}
			for rows.Next() {
				var name, typ string
				if e = rows.Scan(&name, &typ); e != nil {
					break
				}
				types[name] = typ
			}
			if e == nil {
				e = rows.Err()
			}
			rows.Close()
			if e != nil {
				return result, e
			}
			for i := range result.Columns {
				if typ := types[result.Columns[i].Name]; typ != "" {
					result.Columns[i].Type = typ
				}
			}
		case "dm8":
			if err = db.QueryRowContext(ctx, `SELECT COALESCE(c.COMMENTS,'') FROM ALL_TABLES t LEFT JOIN ALL_TAB_COMMENTS c ON c.OWNER=t.OWNER AND c.TABLE_NAME=t.TABLE_NAME WHERE t.OWNER=:1 AND t.TABLE_NAME=:2`, schema, table).Scan(&result.Comment); err != nil {
				return result, err
			}
			indexes = `SELECT INDEX_NAME || ' · ' || UNIQUENESS FROM ALL_INDEXES WHERE OWNER=:1 AND TABLE_NAME=:2 ORDER BY INDEX_NAME`
			constraints = `SELECT CONSTRAINT_NAME || ' · ' || CONSTRAINT_TYPE FROM ALL_CONSTRAINTS WHERE OWNER=:1 AND TABLE_NAME=:2 ORDER BY CONSTRAINT_NAME`
		}
		readList := func(query string) ([]string, error) {
			rows, e := db.QueryContext(ctx, query, schema, table)
			if e != nil {
				return nil, e
			}
			defer rows.Close()
			items := []string{}
			for rows.Next() {
				var value string
				if e = rows.Scan(&value); e != nil {
					return nil, e
				}
				items = append(items, value)
			}
			return items, rows.Err()
		}
		result.Indexes, err = readList(indexes)
		if err != nil {
			return result, err
		}
		result.Constraints, err = readList(constraints)
		if err != nil {
			return result, err
		}
	}
	raw, err := json.Marshal(result)
	if err != nil {
		return result, err
	}
	digest := sha256.Sum256(raw)
	result.Fingerprint = hex.EncodeToString(digest[:])
	return result, nil
}

func (a *App) databaseStructure(w http.ResponseWriter, r *http.Request) {
	item, password, ok := a.databaseConnection(w, r, false)
	if !ok {
		return
	}
	db, err := a.openDatabase(r.Context(), item, password)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	result, err := readTableStructure(ctx, db.DB, item, r.URL.Query().Get("schema"), r.URL.Query().Get("table"))
	if err != nil {
		databaseError(w, err, password)
		return
	}
	writeJSON(w, 200, result)
}

func (a *App) databaseStructureApply(w http.ResponseWriter, r *http.Request) {
	item, password, ok := a.databaseConnection(w, r, true)
	if !ok {
		return
	}
	var in struct {
		Schema      string   `json:"schema"`
		Table       string   `json:"table"`
		Fingerprint string   `json:"fingerprint"`
		Statements  []string `json:"statements"`
		Confirmed   bool     `json:"confirmed"`
	}
	if !decode(w, r, &in) {
		return
	}
	if !in.Confirmed || in.Fingerprint == "" || len(in.Statements) == 0 || len(in.Statements) > 100 {
		fail(w, 400, "请确认结构变更并提供有效的 SQL 语句")
		return
	}
	for _, statement := range in.Statements {
		if strings.TrimSpace(statement) == "" || len(statement) > 20000 || strings.ContainsRune(statement, 0) {
			fail(w, 400, "结构变更语句无效")
			return
		}
	}
	db, err := a.openDatabase(r.Context(), item, password)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()
	current, err := readTableStructure(ctx, db.DB, item, in.Schema, in.Table)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	if current.Fingerprint != in.Fingerprint {
		fail(w, 409, "表结构已变化，请重新读取后再设计")
		return
	}
	for i, statement := range in.Statements {
		a.store.mu.Lock()
		revision := ""
		for _, connection := range a.store.state.Databases {
			if connection.ID == item.ID {
				revision = connection.Revision
				break
			}
		}
		a.store.mu.Unlock()
		if revision != item.Revision {
			fail(w, 409, fmt.Sprintf("连接配置已变化，已完成 %d 条结构变更，请刷新核对", i))
			return
		}
		if _, err = db.ExecContext(ctx, statement); err != nil {
			message := err.Error()
			if password != "" {
				message = strings.ReplaceAll(message, password, "***")
				message = strings.ReplaceAll(message, url.QueryEscape(password), "***")
				message = strings.ReplaceAll(message, url.PathEscape(password), "***")
			}
			if len(message) > 400 {
				message = message[:400]
			}
			fail(w, 400, fmt.Sprintf("第 %d 条执行失败，已完成 %d 条；数据库可能已部分变更，请刷新核对：%s", i+1, i, message))
			return
		}
	}
	writeJSON(w, 200, map[string]int{"completed": len(in.Statements)})
}
