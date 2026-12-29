// 作者：Lethe；创建日期：2026-12-29。
package app

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestDocumentsRootConfigAndErrorMessages(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "does-not-exist")
	t.Setenv("AUTOSHIP_DOCUMENTS_DIR", missing)
	if got := documentsDirPath(); got != missing {
		t.Fatalf("documentsDirPath() = %q, want %q", got, missing)
	}
	_, err := openDocumentsRoot()
	if err == nil {
		t.Fatal("expected missing documents directory to fail")
	}
	rec := httptest.NewRecorder()
	documentRootUnavailable(rec, err)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "AUTOSHIP_DOCUMENTS_DIR") || !strings.Contains(rec.Body.String(), "不存在或尚未挂载") {
		t.Fatalf("unexpected body: %s", rec.Body.String())
	}
}
