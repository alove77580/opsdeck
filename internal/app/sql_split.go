// 作者：Lethe；创建日期：2026-11-05。
package app

import (
	"errors"
	"regexp"
	"strings"
	"unicode"
)

// sqlTableRef 表示脚本或用户指定的表，Schema 为空时使用发布时选定的库或模式。
type sqlTableRef struct {
	Schema string `json:"schema,omitempty"` // 显式限定的库或模式名
	Table  string `json:"table"`            // 表名
}

var (
	sqlDollarTag = regexp.MustCompile(`^\$([A-Za-z_][A-Za-z0-9_]*)?\$`)
	// 达梦过程块内部包含分号，只能以独占一行的斜杠结束。
	sqlBlockStart = regexp.MustCompile(`(?i)^\s*(CREATE\s+(OR\s+REPLACE\s+)?(PROCEDURE|FUNCTION|TRIGGER|PACKAGE|TYPE)\b|BEGIN\b|DECLARE\b)`)
)

// splitSQLScript 按数据库方言把脚本拆成单条语句，跳过只有注释或空白的片段。
// 支持引号与注释、PostgreSQL 美元引用、MySQL DELIMITER 指令、达梦独占一行的斜杠结束符。
func splitSQLScript(script, driver string) ([]string, error) {
	runes := []rune(strings.ReplaceAll(script, "\r\n", "\n"))
	delimiter := []rune(";")
	statements := []string{}
	var current []rune
	meaningful := false // 当前片段是否包含注释以外的内容
	flush := func() {
		if meaningful {
			if text := strings.TrimSpace(string(current)); text != "" {
				statements = append(statements, text)
			}
		}
		current, meaningful = current[:0], false
	}
	lineStart := true
	for i := 0; i < len(runes); {
		if lineStart {
			end := i
			for end < len(runes) && runes[end] != '\n' {
				end++
			}
			line := strings.TrimSpace(string(runes[i:end]))
			if driver == "mysql" && !meaningful && len(line) > 10 && strings.EqualFold(line[:10], "DELIMITER ") {
				value := strings.TrimSpace(line[10:])
				if value == "" || strings.ContainsAny(value, "'\"`") {
					return nil, errors.New("DELIMITER 指令格式无效")
				}
				delimiter = []rune(value)
				current = current[:0]
				i = end
				continue
			}
			if driver == "dm8" && line == "/" {
				flush()
				i = end
				continue
			}
		}
		r := runes[i]
		lineStart = r == '\n'
		switch {
		case r == '\'' || r == '"' || (r == '`' && driver == "mysql"):
			end, err := sqlQuoted(runes, i, driver)
			if err != nil {
				return nil, err
			}
			current = append(current, runes[i:end]...)
			meaningful = true
			i = end
			continue
		case r == '-' && i+1 < len(runes) && runes[i+1] == '-', r == '#' && driver == "mysql":
			end := i
			for end < len(runes) && runes[end] != '\n' {
				end++
			}
			current = append(current, runes[i:end]...)
			i = end
			continue
		case r == '/' && i+1 < len(runes) && runes[i+1] == '*':
			end, err := sqlBlockComment(runes, i, driver == "postgresql")
			if err != nil {
				return nil, err
			}
			current = append(current, runes[i:end]...)
			i = end
			continue
		case r == '$' && driver == "postgresql" && (i == 0 || !sqlIdentRune(runes[i-1])):
			if tag := []rune(sqlDollarTag.FindString(string(runes[i:min(len(runes), i+66)]))); len(tag) > 0 {
				end := -1
				for j := i + len(tag); j <= len(runes)-len(tag); j++ {
					if sqlHasPrefix(runes[j:], tag) {
						end = j + len(tag)
						break
					}
				}
				if end < 0 {
					return nil, errors.New("SQL 中存在未闭合的美元引用")
				}
				current = append(current, runes[i:end]...)
				meaningful = true
				i = end
				continue
			}
		}
		if sqlHasPrefix(runes[i:], delimiter) && !(driver == "dm8" && sqlBlockStart.MatchString(sqlStripComments(string(current)))) {
			flush()
			i += len(delimiter)
			continue
		}
		current = append(current, r)
		if !unicode.IsSpace(r) {
			meaningful = true
		}
		i++
	}
	flush()
	return statements, nil
}

func sqlHasPrefix(runes, prefix []rune) bool {
	if len(prefix) == 0 || len(runes) < len(prefix) {
		return false
	}
	for i := range prefix {
		if runes[i] != prefix[i] {
			return false
		}
	}
	return true
}

func sqlIdentRune(r rune) bool {
	return r == '_' || unicode.IsLetter(r) || unicode.IsDigit(r)
}

// sqlQuoted 返回引号片段结束后的位置；MySQL 字符串还允许反斜杠转义。
func sqlQuoted(runes []rune, start int, driver string) (int, error) {
	quote := runes[start]
	for i := start + 1; i < len(runes); i++ {
		if runes[i] == '\\' && driver == "mysql" && quote != '`' {
			i++
			continue
		}
		if runes[i] == quote {
			if i+1 < len(runes) && runes[i+1] == quote {
				i++
				continue
			}
			return i + 1, nil
		}
	}
	return 0, errors.New("SQL 中存在未闭合的引号")
}

// sqlBlockComment 返回块注释结束后的位置；PostgreSQL 支持嵌套块注释。
func sqlBlockComment(runes []rune, start int, nested bool) (int, error) {
	depth := 0
	for i := start; i+1 < len(runes); i++ {
		if runes[i] == '/' && runes[i+1] == '*' && (depth == 0 || nested) {
			depth++
			i++
			continue
		}
		if runes[i] == '*' && runes[i+1] == '/' {
			depth--
			i++
			if depth == 0 {
				return i + 1, nil
			}
		}
	}
	return 0, errors.New("SQL 中存在未闭合的块注释")
}

// sqlStripComments 去掉注释和字符串内容，仅用于识别语句关键字与涉及表。
func sqlStripComments(statement string) string {
	runes := []rune(statement)
	var out strings.Builder
	for i := 0; i < len(runes); i++ {
		switch {
		case runes[i] == '\'':
			end, err := sqlQuoted(runes, i, "postgresql")
			if err != nil {
				return out.String()
			}
			out.WriteString("''")
			i = end - 1
		case runes[i] == '-' && i+1 < len(runes) && runes[i+1] == '-', runes[i] == '#':
			for i < len(runes) && runes[i] != '\n' {
				i++
			}
			out.WriteRune(' ')
		case runes[i] == '/' && i+1 < len(runes) && runes[i+1] == '*':
			end, err := sqlBlockComment(runes, i, true)
			if err != nil {
				return out.String()
			}
			out.WriteRune(' ')
			i = end - 1
		default:
			out.WriteRune(runes[i])
		}
	}
	return out.String()
}

const sqlNamePattern = "(`[^`]+`|\"[^\"]+\"|[A-Za-z_][A-Za-z0-9_$#]*)(?:\\s*\\.\\s*(`[^`]+`|\"[^\"]+\"|[A-Za-z_][A-Za-z0-9_$#]*))?"

var sqlTablePatterns = []*regexp.Regexp{
	regexp.MustCompile(`(?is)^\s*UPDATE\s+(?:LOW_PRIORITY\s+|IGNORE\s+|ONLY\s+)*` + sqlNamePattern),
	regexp.MustCompile(`(?is)^\s*DELETE\s+(?:LOW_PRIORITY\s+|QUICK\s+|IGNORE\s+)*FROM\s+(?:ONLY\s+)?` + sqlNamePattern),
	regexp.MustCompile(`(?is)^\s*(?:INSERT|REPLACE)\s+(?:LOW_PRIORITY\s+|DELAYED\s+|HIGH_PRIORITY\s+|IGNORE\s+)*(?:INTO\s+)?` + sqlNamePattern),
	regexp.MustCompile(`(?is)^\s*MERGE\s+INTO\s+` + sqlNamePattern),
	regexp.MustCompile(`(?is)^\s*ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?` + sqlNamePattern),
	regexp.MustCompile(`(?is)^\s*TRUNCATE\s+(?:TABLE\s+)?(?:ONLY\s+)?` + sqlNamePattern),
}

var (
	sqlDropTable   = regexp.MustCompile(`(?is)^\s*DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(.+?)(?:\s+(?:CASCADE|RESTRICT|PURGE))?\s*$`)
	sqlRenameTable = regexp.MustCompile(`(?is)^\s*RENAME\s+TABLE\s+(.+)$`)
	sqlNameOnly    = regexp.MustCompile(`(?s)^\s*` + sqlNamePattern + `\s*$`)
	sqlRenamePair  = regexp.MustCompile(`(?is)^\s*` + sqlNamePattern + `\s+TO\s+`)
	sqlReturning   = regexp.MustCompile(`(?i)\bRETURNING\b`)
)

// isSQLResultStatement 判断单条语句是否可能返回行结果集；剥离注释和字面量后按起始关键字判定。
func isSQLResultStatement(statement, driver string) bool {
	text := strings.TrimSpace(sqlStripComments(statement))
	text = strings.TrimSpace(strings.TrimLeft(text, "("))
	if text == "" {
		return false
	}
	fields := strings.Fields(text)
	if len(fields) == 0 {
		return false
	}
	switch strings.ToUpper(fields[0]) {
	case "SELECT", "WITH", "SHOW", "DESC", "DESCRIBE", "EXPLAIN", "VALUES", "TABLE", "PRAGMA":
		return true
	case "INSERT", "UPDATE", "DELETE", "MERGE":
		return driver == "postgresql" && sqlReturning.MatchString(text)
	}
	return false
}

// suggestSQLTables 识别脚本中会改动数据或结构的已有表，作为备份建议；不能替代人工核对。
func suggestSQLTables(statements []string, driver string) []sqlTableRef {
	seen := map[string]bool{}
	out := []sqlTableRef{}
	add := func(first, second string) {
		ref := sqlTableRef{Table: sqlNormalizeName(first, driver)}
		if second != "" {
			ref = sqlTableRef{Schema: sqlNormalizeName(first, driver), Table: sqlNormalizeName(second, driver)}
		}
		key := strings.ToLower(ref.Schema + "\x00" + ref.Table)
		if ref.Table != "" && !seen[key] {
			seen[key] = true
			out = append(out, ref)
		}
	}
	for _, statement := range statements {
		text := sqlStripComments(statement)
		for _, pattern := range sqlTablePatterns {
			if m := pattern.FindStringSubmatch(text); m != nil {
				add(m[1], m[2])
				break
			}
		}
		if m := sqlDropTable.FindStringSubmatch(text); m != nil {
			for _, part := range strings.Split(m[1], ",") {
				if n := sqlNameOnly.FindStringSubmatch(part); n != nil {
					add(n[1], n[2])
				}
			}
		}
		if m := sqlRenameTable.FindStringSubmatch(text); m != nil {
			for _, part := range strings.Split(m[1], ",") {
				if n := sqlRenamePair.FindStringSubmatch(part); n != nil {
					add(n[1], n[2])
				}
			}
		}
	}
	return out
}

// sqlNormalizeName 去掉引号；未加引号时按方言折叠大小写，与数据库实际存储的名称一致。
func sqlNormalizeName(name, driver string) string {
	if len(name) >= 2 && (name[0] == '`' || name[0] == '"') {
		return name[1 : len(name)-1]
	}
	switch driver {
	case "postgresql":
		return strings.ToLower(name)
	case "dm8":
		return strings.ToUpper(name)
	}
	return name
}
