// 作者：Lethe；创建日期：2026-11-17。
package app

import (
	"encoding/json"
	"testing"
)

func TestWhaleAssistantPreferencesRoundTrip(t *testing.T) {
	a := testApp(t)
	cookie := loginCookie(t, a, a.store.state.Users[0].Username, "test-only-initial-password")
	for _, appearance := range []string{"whale-chibi", "whale-mature"} {
		body := map[string]any{"showAssistant": false, "assistantAppearance": appearance, "assistantSize": 120, "assistantOpacity": 85, "assistantHideSeconds": 5}
		if result := request(t, a, "POST", "/api/ai/preferences", body, cookie); result.Code != 200 {
			t.Fatalf("保存形象失败：%d %s", result.Code, result.Body.String())
		}
		result := request(t, a, "GET", "/api/ai/preferences", nil, cookie)
		var saved AIPreference
		if err := json.Unmarshal(result.Body.Bytes(), &saved); err != nil {
			t.Fatal(err)
		}
		if result.Code != 200 || saved.AssistantAppearance != appearance || saved.ShowAssistant || saved.AssistantSize != 120 || saved.AssistantOpacity != 85 {
			t.Fatalf("重新读取丢失形象或显示偏好：%s", result.Body.String())
		}
	}
}
