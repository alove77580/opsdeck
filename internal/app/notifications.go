// 作者：Lethe；创建日期：2026-10-21。
package app

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

type NotificationChannel struct {
	ID          string     `json:"id"`                    // 通知渠道编号
	Name        string     `json:"name"`                  // 管理员定义的渠道名称
	Kind        string     `json:"kind"`                  // bark、webhook、wecom、serverchan、dingtalk 或 feishu
	Enabled     bool       `json:"enabled"`               // 是否启用自动结果通知
	OnSuccess   bool       `json:"onSuccess"`             // 是否通知成功或恢复完成
	OnFailure   bool       `json:"onFailure"`             // 是否通知失败、自动恢复或中断
	Secret      string     `json:"secret,omitempty"`      // 加密后的完整连接配置，只用于持久化
	HasConfig   bool       `json:"hasConfig"`             // 前端是否可保留现有连接配置
	LastAttempt *time.Time `json:"lastAttempt,omitempty"` // 最近一次发送或测试时间
	LastResult  string     `json:"lastResult,omitempty"`  // 最近一次发送结果，不含远端原文与凭据
}

type NotificationConfig struct {
	Endpoint      string            `json:"endpoint"`          // 完整通知地址，Bark 使用包含设备密钥的推送地址
	SigningSecret string            `json:"signingSecret"`     // 钉钉或飞书的可选签名密钥
	Headers       map[string]string `json:"headers,omitempty"` // 通用 Webhook 的自定义请求头，整体加密保存
}

func publicNotification(channel NotificationChannel) NotificationChannel {
	channel.HasConfig = channel.Secret != ""
	channel.Secret = ""
	return channel
}

func (s *Store) notificationConfig(channel NotificationChannel) (NotificationConfig, error) {
	var config NotificationConfig
	// 复用主密钥封装，不额外生成明文配置文件。
	credentials, err := s.decrypt(channel.Secret)
	if err != nil {
		return config, errors.New("通知配置解密失败，请重新保存连接配置")
	}
	if json.Unmarshal([]byte(credentials.Password), &config) != nil {
		return config, errors.New("通知配置无效")
	}
	return config, nil
}

func validNotification(kind string, config NotificationConfig) error {
	switch kind {
	case "bark", "webhook", "wecom", "serverchan", "dingtalk", "feishu":
	default:
		return errors.New("不支持的通知类型")
	}
	u, err := url.Parse(config.Endpoint)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil || u.Fragment != "" || len(config.Endpoint) > 4096 {
		return errors.New("请填写不含账号密码或片段的完整 HTTP/HTTPS 推送地址")
	}
	if ip := net.ParseIP(u.Hostname()); ip != nil && !outboundIPAllowed(ip) {
		return errors.New("通知地址指向内网或特殊地址，请由管理员配置允许网段")
	}
	// 机器人协议固定到相应官方服务，通用 Webhook 与 Bark 允许自建服务。
	if (kind == "wecom" && (u.Scheme != "https" || u.Host != "qyapi.weixin.qq.com" || u.Path != "/cgi-bin/webhook/send" || u.Query().Get("key") == "")) ||
		(kind == "dingtalk" && (u.Scheme != "https" || u.Host != "oapi.dingtalk.com" || u.Path != "/robot/send" || u.Query().Get("access_token") == "")) ||
		(kind == "feishu" && (u.Scheme != "https" || u.Host != "open.feishu.cn" || !strings.HasPrefix(u.Path, "/open-apis/bot/v2/hook/"))) ||
		(kind == "serverchan" && (u.Scheme != "https" || u.Host != "sctapi.ftqq.com" || !strings.HasSuffix(u.Path, ".send"))) {
		return errors.New("请使用该渠道提供的完整官方推送地址")
	}
	if len(config.SigningSecret) > 512 {
		return errors.New("签名密钥过长")
	}
	if kind != "webhook" && len(config.Headers) > 0 {
		return errors.New("自定义请求头仅支持通用 Webhook")
	}
	if len(config.Headers) > 16 {
		return errors.New("最多配置 16 个请求头")
	}
	for key, value := range config.Headers {
		if key == "" || len(key) > 100 || len(value) > 4096 || strings.ContainsAny(value, "\r\n") {
			return errors.New("请求头格式无效")
		}
		for _, c := range key {
			if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.ContainsRune("!#$%&'*+-.^_`|~", c)) {
				return errors.New("请求头名称无效")
			}
		}
		switch strings.ToLower(key) {
		case "host", "content-length", "content-type", "connection", "transfer-encoding", "cookie":
			return errors.New("不能覆盖此请求头")
		}
	}
	return nil
}

func (a *App) listNotifications(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	out := []NotificationChannel{}
	for _, channel := range a.store.state.Notifications {
		out = append(out, publicNotification(channel))
	}
	writeJSON(w, 200, out)
}

func (a *App) saveNotification(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	var in struct {
		ID        string              `json:"id"`
		Name      string              `json:"name"`
		Kind      string              `json:"kind"`
		Enabled   bool                `json:"enabled"`
		OnSuccess bool                `json:"onSuccess"`
		OnFailure bool                `json:"onFailure"`
		Config    *NotificationConfig `json:"config"`
	}
	if !decode(w, r, &in) {
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || utf8.RuneCountInString(in.Name) > 60 || strings.ContainsAny(in.Name, "\r\n") {
		fail(w, 400, "渠道名称必填且不超过 60 字")
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	index := -1
	channel := NotificationChannel{}
	for i, existing := range a.store.state.Notifications {
		if existing.ID == in.ID {
			index, channel = i, existing
			break
		}
	}
	if in.ID != "" && index < 0 {
		fail(w, 404, "通知渠道不存在")
		return
	}
	if index < 0 && len(a.store.state.Notifications) >= 20 {
		fail(w, 400, "最多配置 20 个通知渠道")
		return
	}
	if in.Config == nil && (channel.Secret == "" || channel.Kind != in.Kind) {
		fail(w, 400, "请填写连接配置")
		return
	}
	if in.Config != nil {
		in.Config.Endpoint = strings.TrimSpace(in.Config.Endpoint)
		in.Config.SigningSecret = strings.TrimSpace(in.Config.SigningSecret)
		if err := validNotification(in.Kind, *in.Config); err != nil {
			fail(w, 400, err.Error())
			return
		}
		secret, err := a.store.encrypt(Credentials{Password: payload(in.Config)})
		if err != nil {
			fail(w, 500, "通知配置加密失败")
			return
		}
		channel.Secret = secret
		channel.LastAttempt, channel.LastResult = nil, ""
	}
	channel.Name, channel.Kind, channel.Enabled, channel.OnSuccess, channel.OnFailure = in.Name, in.Kind, in.Enabled, in.OnSuccess, in.OnFailure
	previous := append([]NotificationChannel(nil), a.store.state.Notifications...)
	if index >= 0 {
		a.store.state.Notifications[index] = channel
	} else {
		channel.ID = newID()
		a.store.state.Notifications = append(a.store.state.Notifications, channel)
	}
	if err := a.store.saveLocked(); err != nil {
		a.store.state.Notifications = previous
		fail(w, 500, "通知配置保存失败")
		return
	}
	writeJSON(w, 200, publicNotification(channel))
}

func (a *App) deleteNotification(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	previous := a.store.state.Notifications
	next := []NotificationChannel{}
	for _, channel := range previous {
		if channel.ID != r.PathValue("id") {
			next = append(next, channel)
		}
	}
	if len(next) == len(previous) {
		fail(w, 404, "通知渠道不存在")
		return
	}
	a.store.state.Notifications = next
	if a.store.saveLocked() != nil {
		a.store.state.Notifications = previous
		fail(w, 500, "删除通知配置失败")
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (a *App) notificationSnapshot() []NotificationChannel {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	return append([]NotificationChannel(nil), a.store.state.Notifications...)
}

func (a *App) recordNotification(channel NotificationChannel, result string) {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	for i, current := range a.store.state.Notifications {
		// 测试期间若重配或删除渠道，旧请求的结果不得覆盖新配置。
		if current.ID == channel.ID && current.Secret == channel.Secret {
			now := time.Now()
			a.store.state.Notifications[i].LastAttempt, a.store.state.Notifications[i].LastResult = &now, result
			if a.store.saveLocked() != nil {
				a.store.state.Notifications[i] = current
			}
			return
		}
	}
}

func (a *App) testNotification(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	for _, channel := range a.notificationSnapshot() {
		if channel.ID != r.PathValue("id") {
			continue
		}
		err := a.sendNotification(r.Context(), channel, "云舵 通知测试", "云舵 推送通知连接测试\n操作人："+u.Username, nil)
		result := "测试发送成功"
		if err != nil {
			result = err.Error()
		}
		a.recordNotification(channel, result)
		if err != nil {
			fail(w, 400, result)
			return
		}
		writeJSON(w, 200, map[string]bool{"ok": true})
		return
	}
	fail(w, 404, "通知渠道不存在")
}

func notificationSuccess(status string) bool { return status == "succeeded" || status == "restored" }

// taskDatabaseFailed 判断发布附带的数据库变更是否失败或部分生效，此时通知按失败处理。
func taskDatabaseFailed(task Task) bool {
	return task.Database != nil && (task.Database.Status == "failed" || task.Database.Status == "partial")
}

// databaseNotificationLine 生成通知中的数据库结果摘要，不包含脚本正文。
func databaseNotificationLine(d *ReleaseDatabase) string {
	status := map[string]string{"succeeded": "变更成功", "failed": "变更失败", "partial": "部分生效，需核对", "skipped": "未执行", "pending": "未执行"}[d.Status]
	if status == "" {
		status = d.Status
	}
	return fmt.Sprintf("\n数据库：%s · %s · %s（%d/%d 条）", notificationText(d.ConnectionName, 60), notificationText(d.Schema, 60), status, d.Executed, d.Statements)
}

// notificationSiteNote 按服务器和网站编号读取发送时的备注，网站恢复任务沿用原网站的当前备注。
func (a *App) notificationSiteNote(task Task) string {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	isSite := task.Kind == "site"
	if task.Kind == "rollback" {
		for _, original := range a.store.state.Tasks {
			if original.ID == task.OriginalTask {
				isSite = original.Kind == "site" && original.ServerID == task.ServerID && original.Target == task.Target
				break
			}
		}
	}
	if !isSite {
		return ""
	}
	return strings.TrimSpace(a.store.state.SiteNotes[task.ServerID][task.Target])
}

func (a *App) notifyTask(task Task, channels []NotificationChannel) {
	// 脚本输出可能包含业务敏感信息；这里只通知发布、批量发布及恢复任务。
	if task.Kind == "script" || task.Kind == "container" || task.Kind == "cleanup" || task.Kind == "env_install" {
		return
	}
	// 恢复任务自身会推送结果，原发布记录被标为已恢复时不重复发送同一次恢复通知。
	if task.Status == "restored" && task.Kind != "rollback" {
		return
	}
	task.Status = releaseStatus(task)
	status := map[string]string{"partial": "部分成功，应用已发布，数据库变更未完成", "succeeded": "发布成功", "restored": "已恢复旧版", "failed": "发布失败", "rolled_back": "发布失败，已自动恢复旧版", "interrupted": "执行中断，需要核对"}[task.Status]
	if status == "" {
		return
	}
	if task.Kind == "rollback" && task.Status == "succeeded" {
		status = "恢复旧版成功"
	}
	success := notificationSuccess(task.Status) && !taskDatabaseFailed(task)
	if task.Status == "succeeded" && taskDatabaseFailed(task) {
		status = "应用发布成功，数据库变更未完成"
	} else if task.Status == "failed" && taskDatabaseFailed(task) {
		status = "数据库变更失败，未发布应用"
	}
	title := "云舵 · " + status
	duration := time.Duration(0)
	if task.Finished != nil {
		duration = task.Finished.Sub(task.Created).Truncate(time.Second)
		if duration < 0 {
			duration = 0
		}
	}
	siteNote := a.notificationSiteNote(task)
	targetDisplay := notificationText(task.TargetName, 140)
	if siteNote != "" {
		// 所有渠道共用同一正文，同时保留备注和原始标识，限制长度以适配文本通知。
		targetDisplay = notificationText(siteNote, 80) + "（" + targetDisplay + "）"
	}
	actorName := task.ActorName
	if actorName == "" {
		actorName = task.Actor
	}
	actorName = a.actorDisplay(task.ActorID, actorName)
	body := fmt.Sprintf("%s\n服务器：%s\n目标：%s\n操作人：%s\n总耗时：%s\n任务编号：%s", title, notificationText(task.ServerName, 100), targetDisplay, notificationText(actorName, 60), duration, task.ID)
	if task.Database != nil {
		body += databaseNotificationLine(task.Database)
	}
	if !success && len(task.Events) > 0 {
		body += "\n结果摘要：" + notificationText(task.Events[len(task.Events)-1].Message, 180)
	}
	data := map[string]any{"event": "release.finished", "taskId": task.ID, "server": task.ServerName, "target": task.TargetName, "kind": task.Kind, "status": task.Status, "actor": task.Actor, "created": task.Created, "finished": task.Finished, "durationSeconds": duration.Seconds()}
	data["actorName"] = actorName
	data["siteNote"], data["targetDisplay"] = siteNote, targetDisplay
	for _, channel := range channels {
		if !channel.Enabled || (success && !channel.OnSuccess) || (!success && !channel.OnFailure) {
			continue
		}
		err := a.sendNotification(context.Background(), channel, title, body, data)
		result := "发送成功"
		if err != nil {
			result = err.Error()
		}
		a.recordNotification(channel, result)
		a.event(task.ID, "推送通知「"+channel.Name+"」："+result)
	}
}

func notificationText(value string, max int) string {
	runes := []rune(strings.ReplaceAll(strings.ReplaceAll(value, "\r", " "), "\n", " "))
	if len(runes) > max {
		return string(runes[:max]) + "…"
	}
	return string(runes)
}

func (a *App) sendNotification(parent context.Context, channel NotificationChannel, title, body string, data map[string]any) error {
	config, err := a.store.notificationConfig(channel)
	if err != nil {
		return err
	}
	if err := validNotification(channel.Kind, config); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(parent, 15*time.Second)
	defer cancel()
	req, err := notificationRequest(ctx, config, channel.Kind, title, body, data, time.Now())
	if err != nil {
		return err
	}
	// 不跟随跳转，防止认证头或推送内容被转发到其他目标。
	client := &http.Client{Transport: outboundTransport(), Timeout: 15 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
	defer client.CloseIdleConnections()
	response, err := client.Do(req)
	if err != nil {
		return errors.New("发送失败：连接异常或超时，请检查地址及网络")
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return fmt.Errorf("发送失败：HTTP %d", response.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(response.Body, (64<<10)+1))
	if err != nil || len(raw) > 64<<10 {
		return errors.New("发送失败：通知服务响应异常")
	}
	return notificationResponse(channel.Kind, raw)
}

// notificationResponse 同时检查 HTTP 与渠道业务码；错误原文可能包含 token，禁止直接回显。
func notificationResponse(kind string, raw []byte) error {
	// 通用 Webhook 的响应格式由接收端定义，只以 HTTP 状态判断接收结果。
	if kind == "webhook" {
		return nil
	}
	var result map[string]json.RawMessage
	if json.Unmarshal(raw, &result) != nil || result == nil {
		return errors.New("发送失败：通知服务未返回有效结果")
	}
	key := "code"
	if kind == "wecom" || kind == "dingtalk" {
		key = "errcode"
	}
	if kind == "feishu" && result[key] == nil {
		key = "StatusCode"
	}
	value, exists := result[key]
	var code *int
	if !exists || json.Unmarshal(value, &code) != nil || code == nil {
		return errors.New("发送失败：通知服务未返回有效状态码")
	}
	if (kind == "bark" && *code != 200) || (kind != "bark" && *code != 0) {
		return fmt.Errorf("发送失败：渠道返回错误码 %d，请检查密钥、签名或机器人安全设置", *code)
	}
	return nil
}

// notificationRequest 单独构造协议请求，便于在不连接真实通知服务时核对签名和消息格式。
func notificationRequest(ctx context.Context, config NotificationConfig, kind, title, body string, data map[string]any, now time.Time) (*http.Request, error) {
	endpoint, _ := url.Parse(config.Endpoint)
	var content any
	contentType := "application/json; charset=utf-8"
	var raw []byte
	var err error
	switch kind {
	case "bark":
		content = map[string]any{"title": title, "body": body, "group": "云舵"}
	case "webhook":
		content = map[string]any{"title": title, "body": body, "data": data}
	case "wecom", "dingtalk":
		content = map[string]any{"msgtype": "text", "text": map[string]string{"content": body}}
		if kind == "dingtalk" && config.SigningSecret != "" {
			stamp := strconv.FormatInt(now.UnixMilli(), 10)
			mac := hmac.New(sha256.New, []byte(config.SigningSecret))
			_, _ = mac.Write([]byte(stamp + "\n" + config.SigningSecret))
			query := endpoint.Query()
			query.Set("timestamp", stamp)
			query.Set("sign", base64.StdEncoding.EncodeToString(mac.Sum(nil)))
			endpoint.RawQuery = query.Encode()
		}
	case "feishu":
		message := map[string]any{"msg_type": "text", "content": map[string]string{"text": body}}
		if config.SigningSecret != "" {
			stamp := strconv.FormatInt(now.Unix(), 10)
			mac := hmac.New(sha256.New, []byte(stamp+"\n"+config.SigningSecret))
			message["timestamp"], message["sign"] = stamp, base64.StdEncoding.EncodeToString(mac.Sum(nil))
		}
		content = message
	case "serverchan":
		raw = []byte(url.Values{"title": {title}, "desp": {body}}.Encode())
		contentType = "application/x-www-form-urlencoded"
	}
	if raw == nil {
		raw, err = json.Marshal(content)
		if err != nil {
			return nil, errors.New("通知内容生成失败")
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint.String(), bytes.NewReader(raw))
	if err != nil {
		return nil, errors.New("通知请求生成失败")
	}
	req.Header.Set("Content-Type", contentType)
	for key, value := range config.Headers {
		req.Header.Set(key, value)
	}
	return req, nil
}
