// 作者：Lethe；创建日期：2026-10-28。
package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"
)

type aiHTTPError struct {
	code int
	body string
}

func (e *aiHTTPError) Error() string {
	switch e.code {
	case 401, 403:
		return fmt.Sprintf("模型接口拒绝认证或权限不足（HTTP %d），请核对 API Key、模型权限及余额", e.code)
	case 404:
		return "模型接口不存在（HTTP 404），请核对基础地址和模型编号"
	case 429:
		return "模型接口限流或额度不足（HTTP 429），未自动重试"
	default:
		return fmt.Sprintf("模型接口返回 HTTP %d，请核对模型、平台配置或服务状态", e.code)
	}
}

func aiRequest(ctx context.Context, endpoint, key string, body any) ([]byte, error) {
	var data []byte
	var err error
	method := "GET"
	if body != nil {
		method = "POST"
		data, err = json.Marshal(body)
		if err != nil {
			return nil, errors.New("模型请求编码失败")
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 150*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, method, endpoint, bytes.NewReader(data))
	if err != nil {
		return nil, errors.New("模型接口地址无效")
	}
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	// 不携带密钥跟随重定向，避免接口地址错误时将密钥转发到其他主机。
	client := &http.Client{Transport: outboundTransport(), CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	defer client.CloseIdleConnections()
	response, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, errors.New("模型请求超时或连接中断，结果及用量可能未知；未自动重试")
		}
		return nil, errors.New("无法连接模型接口，请检查地址、证书和网络；未自动重试")
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(response.Body, (4<<20)+1))
	if err != nil || len(raw) > 4<<20 {
		return nil, errors.New("模型接口响应读取失败或超过 4 MiB 限制，用量未知")
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, &aiHTTPError{code: response.StatusCode, body: string(raw)}
	}
	return raw, nil
}

func aiModelsFromResponse(data []byte) ([]string, error) {
	var response struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
		Models json.RawMessage `json:"models"`
	}
	if json.Unmarshal(data, &response) != nil {
		return nil, errors.New("接口未返回兼容的模型列表，可手动填写模型编号")
	}
	set := map[string]bool{}
	for _, item := range response.Data {
		if item.ID != "" && len(item.ID) <= 256 {
			set[item.ID] = true
		}
	}
	if len(set) == 0 && len(response.Models) > 0 {
		var names []string
		if json.Unmarshal(response.Models, &names) == nil {
			for _, name := range names {
				if name != "" && len(name) <= 256 {
					set[name] = true
				}
			}
		}
	}
	if len(set) == 0 {
		return nil, errors.New("接口未返回可用模型，请检查权限或手动填写模型编号")
	}
	if len(set) > 2000 {
		return nil, errors.New("模型列表超过 2000 项，请手动填写需要使用的模型")
	}
	result := []string{}
	for name := range set {
		result = append(result, name)
	}
	return result, nil
}
