// 作者：Lethe；创建日期：2026-12-14。
package app

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func createTestSiteZip(t *testing.T, dir, name string) (string, string) {
	t.Helper()
	zipPath := filepath.Join(dir, name)
	f, err := os.Create(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	w, err := zw.Create("index.html")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write([]byte("<!doctype html><html><body>opsdeck local test</body></html>")); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(raw)
	return zipPath, hex.EncodeToString(sum[:])
}

func TestLocalTokenAuthAndImportLocalArtifact(t *testing.T) {
	const token = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	t.Setenv("AUTOSHIP_LOCAL_TOKEN", token)
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "")
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD_FILE", "")

	dataDir := t.TempDir()
	a, err := New(dataDir, t.TempDir())
	if err != nil {
		t.Fatalf("本机令牌模式初始化失败：%v", err)
	}
	defer a.Close()
	handler := a.Handler()

	// 1. 不带令牌访问受保护接口应返回 401
	req := httptest.NewRequest(http.MethodGet, "/api/me", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("未携带令牌期望 401，实际 %d", rec.Code)
	}

	// 2. 错误令牌应返回 401
	req = httptest.NewRequest(http.MethodGet, "/api/me", nil)
	req.Header.Set("X-AutoShip-Local-Token", "wrong-token")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("错误令牌期望 401，实际 %d", rec.Code)
	}

	// 3. 合法令牌访问 /api/me 应免密返回管理员信息并标注 localMode=true
	req = httptest.NewRequest(http.MethodGet, "/api/me", nil)
	req.Header.Set("X-AutoShip-Local-Token", token)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("合法令牌期望 200，实际 %d，正文：%s", rec.Code, rec.Body.String())
	}
	var me map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &me); err != nil {
		t.Fatalf("解析 /api/me 响应失败：%v", err)
	}
	if me["username"] != "local-admin" || me["localMode"] != true {
		t.Fatalf("期望返回 local-admin 与 localMode=true，实际：%v", me)
	}

	// 4. 正常调用 POST /api/artifacts/import-local 导入本机前端 ZIP
	srcDir := t.TempDir()
	zipPath, expectedHash := createTestSiteZip(t, srcDir, "demo-site.zip")
	body, _ := json.Marshal(map[string]string{"path": zipPath, "kind": "site"})
	req = httptest.NewRequest(http.MethodPost, "/api/artifacts/import-local", bytes.NewReader(body))
	req.Header.Set("X-AutoShip-Request", "1")
	req.Header.Set("X-AutoShip-Local-Token", token)
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("本机直读导入期望 201，实际 %d，正文：%s", rec.Code, rec.Body.String())
	}
	var imported Artifact
	if err := json.Unmarshal(rec.Body.Bytes(), &imported); err != nil {
		t.Fatalf("解析导入响应失败：%v", err)
	}
	if imported.Name != "demo-site.zip" || imported.Kind != "site" || imported.SHA256 != expectedHash || imported.Size <= 0 {
		t.Fatalf("导入结果不匹配：%+v", imported)
	}

	// 5. 拦截相对路径、目录、类型不匹配
	invalidCases := []struct {
		name string
		body map[string]string
	}{
		{"相对路径", map[string]string{"path": "demo-site.zip", "kind": "site"}},
		{"目录路径", map[string]string{"path": srcDir, "kind": "site"}},
		{"不存在文件", map[string]string{"path": filepath.Join(srcDir, "missing.zip"), "kind": "site"}},
		{"类型不匹配", map[string]string{"path": zipPath, "kind": "jar"}},
	}
	for _, tc := range invalidCases {
		raw, _ := json.Marshal(tc.body)
		req = httptest.NewRequest(http.MethodPost, "/api/artifacts/import-local", bytes.NewReader(raw))
		req.Header.Set("X-AutoShip-Request", "1")
		req.Header.Set("X-AutoShip-Local-Token", token)
		req.Header.Set("Content-Type", "application/json")
		rec = httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("用例 %s 期望 400，实际 %d，正文：%s", tc.name, rec.Code, rec.Body.String())
		}
	}
}

func TestStandardModeBlocksImportLocal(t *testing.T) {
	t.Setenv("AUTOSHIP_LOCAL_TOKEN", "")
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "StandardModePass123!")

	a, err := New(t.TempDir(), t.TempDir())
	if err != nil {
		t.Fatalf("普通模式初始化失败：%v", err)
	}
	defer a.Close()
	handler := a.Handler()

	// 普通模式先登录获取会话 Cookie
	loginBody, _ := json.Marshal(map[string]any{"username": "admin", "password": "StandardModePass123!"})
	loginReq := httptest.NewRequest(http.MethodPost, "/api/login", bytes.NewReader(loginBody))
	loginReq.Header.Set("X-AutoShip-Request", "1")
	loginReq.Header.Set("Content-Type", "application/json")
	loginRec := httptest.NewRecorder()
	handler.ServeHTTP(loginRec, loginReq)
	if loginRec.Code != http.StatusOK {
		t.Fatalf("普通模式登录期望 200，实际 %d", loginRec.Code)
	}
	cookies := loginRec.Result().Cookies()

	// 普通模式 /api/me 不应返回 localMode=true
	meReq := httptest.NewRequest(http.MethodGet, "/api/me", nil)
	for _, c := range cookies {
		meReq.AddCookie(c)
	}
	meRec := httptest.NewRecorder()
	handler.ServeHTTP(meRec, meReq)
	if meRec.Code != http.StatusOK {
		t.Fatalf("普通模式 /api/me 期望 200，实际 %d", meRec.Code)
	}
	var me map[string]any
	_ = json.Unmarshal(meRec.Body.Bytes(), &me)
	if me["localMode"] == true {
		t.Fatalf("普通模式不应返回 localMode=true：%v", me)
	}

	// 普通模式调用 /api/artifacts/import-local 必须返回 403
	zipPath, _ := createTestSiteZip(t, t.TempDir(), "blocked.zip")
	raw, _ := json.Marshal(map[string]string{"path": zipPath, "kind": "site"})
	req := httptest.NewRequest(http.MethodPost, "/api/artifacts/import-local", bytes.NewReader(raw))
	req.Header.Set("X-AutoShip-Request", "1")
	req.Header.Set("Content-Type", "application/json")
	for _, c := range cookies {
		req.AddCookie(c)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("普通模式调用 import-local 期望 403，实际 %d，正文：%s", rec.Code, rec.Body.String())
	}
}
