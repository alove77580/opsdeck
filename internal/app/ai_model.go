// 作者：Lethe；创建日期：2026-11-10。
package app

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/cloudwego/eino/components/model"
	"github.com/cloudwego/eino/schema"
)

// aiAgentModel 是唯一的模型适配层，聊天与智能体共用请求、兼容处理和用量累计。
type aiAgentModel struct {
	provider  AIProvider
	key, name string
	test      bool
	tools     []*schema.ToolInfo
	meter     *aiAgentMeter
	responses bool
	authorize func(context.Context) bool
}

type aiAgentMeter struct {
	sync.Mutex
	calls                int
	input, output, total *int64
	billing              *aiBilling
	costComplete         bool
	modelElapsed         time.Duration // 仅累计模型请求耗时，不包含工具执行与等待发布的时间
}

func aiSumKnown(sum **int64, value *int64, first bool) {
	if value == nil || *value < 0 || *value > 1e12 {
		*sum = nil
		return
	}
	if first {
		n := *value
		*sum = &n
	} else if *sum != nil {
		**sum += *value
	}
}

func (m *aiAgentMeter) add(raw []byte, base string) {
	var response struct {
		Usage *struct {
			Prompt     *int64 `json:"prompt_tokens"`
			Completion *int64 `json:"completion_tokens"`
			Input      *int64 `json:"input_tokens"`
			Output     *int64 `json:"output_tokens"`
			Total      *int64 `json:"total_tokens"`
		} `json:"usage"`
	}
	_ = json.Unmarshal(raw, &response)
	var input, output, total *int64
	if response.Usage != nil {
		input, output, total = response.Usage.Prompt, response.Usage.Completion, response.Usage.Total
		if input == nil {
			input = response.Usage.Input
		}
		if output == nil {
			output = response.Usage.Output
		}
		if total == nil && input != nil && output != nil && *input >= 0 && *output >= 0 && *input <= 1e12 && *output <= 1e12 {
			n := *input + *output
			total = &n
		}
	}
	billing := aiReadBilling(raw, base)
	m.Lock()
	defer m.Unlock()
	first := m.calls == 0
	m.calls++
	aiSumKnown(&m.input, input, first)
	aiSumKnown(&m.output, output, first)
	aiSumKnown(&m.total, total, first)
	if first {
		m.billing = &aiBilling{}
		m.costComplete = true
	}
	if billing == nil {
		m.costComplete = false
		m.billing.Cost = nil
		m.billing.CachedInput = nil
		m.billing.CacheWriteInput = nil
		return
	}
	aiSumKnown(&m.billing.CachedInput, billing.CachedInput, first)
	aiSumKnown(&m.billing.CacheWriteInput, billing.CacheWriteInput, first)
	if billing.Cost == nil || (!first && m.billing.Currency != billing.Currency) {
		m.costComplete = false
	}
	if m.costComplete {
		if first {
			n := *billing.Cost
			m.billing.Cost = &n
			m.billing.Currency = billing.Currency
		} else {
			*m.billing.Cost += *billing.Cost
		}
	} else {
		m.billing.Cost = nil
	}
}

func (m *aiAgentModel) WithTools(tools []*schema.ToolInfo) (model.ToolCallingChatModel, error) {
	copy := *m
	copy.tools = append([]*schema.ToolInfo(nil), tools...)
	return &copy, nil
}

func (m *aiAgentModel) Stream(ctx context.Context, messages []*schema.Message, opts ...model.Option) (*schema.StreamReader[*schema.Message], error) {
	result, err := m.Generate(ctx, messages, opts...)
	if err != nil {
		return nil, err
	}
	return schema.StreamReaderFromArray([]*schema.Message{result}), nil
}

func (m *aiAgentModel) Generate(ctx context.Context, messages []*schema.Message, _ ...model.Option) (*schema.Message, error) {
	if m.authorize != nil && !m.authorize(ctx) {
		return nil, errors.New("当前账号已停用或失去智能体权限，未继续调用模型")
	}
	m.meter.Lock()
	calls := m.meter.calls
	m.meter.Unlock()
	if calls >= 12 {
		return nil, errors.New("已达到本轮 12 次模型调用上限；请查看执行过程和已受理任务，按需继续")
	}
	limit := 16384
	if m.test {
		limit = 128
	}
	request := map[string]any{"model": m.name, "stream": false, "messages": aiAgentWireMessages(messages, false), "max_tokens": limit}
	if strings.HasPrefix(m.name, "o1") || strings.HasPrefix(m.name, "o3") || strings.HasPrefix(m.name, "o4") || strings.HasPrefix(m.name, "gpt-5") || strings.HasPrefix(m.name, "gpt-6") {
		if m.test {
			limit = 1024
		}
		delete(request, "max_tokens")
		request["max_completion_tokens"] = limit
	}
	if err := m.bindWireTools(request, false); err != nil {
		return nil, err
	}
	started := time.Now()
	defer func() { m.meter.Lock(); m.meter.modelElapsed += time.Since(started); m.meter.Unlock() }()
	var raw []byte
	var err error
	if !m.responses {
		raw, err = aiRequest(ctx, m.provider.BaseURL+"/chat/completions", m.key, request)
		var rejected *aiHTTPError
		if errors.As(err, &rejected) && rejected.code == 400 {
			name := "max_tokens"
			if _, ok := request["max_completion_tokens"]; ok {
				name = "max_completion_tokens"
			}
			lower := strings.ToLower(rejected.body)
			if strings.Contains(lower, name) && (strings.Contains(lower, "unsupported") || strings.Contains(lower, "not supported") || strings.Contains(lower, "unknown")) {
				delete(request, name)
				other := "max_completion_tokens"
				if name == other {
					other = "max_tokens"
				}
				request[other] = limit
				raw, err = aiRequest(ctx, m.provider.BaseURL+"/chat/completions", m.key, request)
			}
		}
		var endpoint *aiHTTPError
		if errors.As(err, &endpoint) && (endpoint.code == 404 || endpoint.code == 405 || (endpoint.code == 400 && strings.Contains(strings.ToLower(endpoint.body), "responses"))) {
			m.responses = true
		}
	}
	if m.responses {
		request = map[string]any{"model": m.name, "input": aiAgentWireMessages(messages, true), "stream": false, "store": false, "max_output_tokens": limit}
		if err = m.bindWireTools(request, true); err != nil {
			return nil, err
		}
		raw, err = aiRequest(ctx, m.provider.BaseURL+"/responses", m.key, request)
	}
	if err != nil {
		// 已发出的请求发生不确定失败时，整轮用量保持未知，不把前几步当作总量。
		m.meter.add(nil, m.provider.BaseURL)
		return nil, err
	}
	m.meter.add(raw, m.provider.BaseURL)
	return aiParseAgentReply(raw, m.responses)
}

func (m *aiAgentModel) bindWireTools(body map[string]any, responses bool) error {
	if len(m.tools) == 0 {
		return nil
	}
	tools := []map[string]any{}
	for _, info := range m.tools {
		params, err := info.ToJSONSchema()
		if err != nil {
			return err
		}
		fn := map[string]any{"name": info.Name, "description": info.Desc, "parameters": params}
		if responses {
			fn["type"] = "function"
			tools = append(tools, fn)
		} else {
			tools = append(tools, map[string]any{"type": "function", "function": fn})
		}
	}
	body["tools"] = tools
	body["parallel_tool_calls"] = false
	return nil
}

func aiParseAgentReply(raw []byte, responses bool) (*schema.Message, error) {
	result := &schema.Message{Role: schema.Assistant}
	if !responses {
		var reply struct {
			Choices []struct {
				Message struct {
					Content   json.RawMessage   `json:"content"`
					Refusal   string            `json:"refusal"`
					ToolCalls []schema.ToolCall `json:"tool_calls"`
				} `json:"message"`
				Finish string `json:"finish_reason"`
			} `json:"choices"`
		}
		if json.Unmarshal(raw, &reply) != nil || len(reply.Choices) == 0 {
			return nil, errors.New("模型未返回兼容的回答；用量可能未知")
		}
		msg := reply.Choices[0].Message
		_ = json.Unmarshal(msg.Content, &result.Content)
		if result.Content == "" {
			var parts []struct {
				Text string `json:"text"`
			}
			if json.Unmarshal(msg.Content, &parts) == nil {
				for _, p := range parts {
					result.Content += p.Text
				}
			}
		}
		if result.Content == "" {
			result.Content = msg.Refusal
		}
		result.ToolCalls = msg.ToolCalls
		if reply.Choices[0].Finish == "length" {
			if len(result.ToolCalls) > 0 {
				return nil, errors.New("模型工具参数被截断，未执行工具")
			}
			result.Content += "\n\n（回答已达到本次输出长度上限，可能尚未完整。）"
		}
	} else {
		var reply struct {
			Status string `json:"status"`
			Output []struct {
				Type      string `json:"type"`
				CallID    string `json:"call_id"`
				Name      string `json:"name"`
				Arguments string `json:"arguments"`
				Content   []struct {
					Text    string `json:"text"`
					Refusal string `json:"refusal"`
				} `json:"content"`
			} `json:"output"`
		}
		if json.Unmarshal(raw, &reply) != nil {
			return nil, errors.New("Responses 接口未返回兼容的 JSON 回答")
		}
		if reply.Status == "failed" || reply.Status == "cancelled" || reply.Status == "incomplete" {
			return nil, errors.New("Responses 模型执行未完整结束，未执行本步工具")
		}
		for _, item := range reply.Output {
			if item.Type == "function_call" {
				result.ToolCalls = append(result.ToolCalls, schema.ToolCall{ID: item.CallID, Type: "function", Function: schema.FunctionCall{Name: item.Name, Arguments: item.Arguments}})
			}
			for _, content := range item.Content {
				result.Content += content.Text + content.Refusal
			}
		}
	}
	if len(result.ToolCalls) > 8 {
		return nil, errors.New("单步工具调用超过 8 个限制")
	}
	for _, call := range result.ToolCalls {
		if call.ID == "" || call.Function.Name == "" || !json.Valid([]byte(call.Function.Arguments)) {
			return nil, errors.New("模型返回无效工具调用，未执行本步工具")
		}
	}
	if strings.TrimSpace(result.Content) == "" && len(result.ToolCalls) == 0 {
		return nil, errors.New("模型返回了空回答，已记录接口返回的用量")
	}
	return result, nil
}

// aiAgentWireMessages 保留图片、工具调用与结果关联，兼容两种上游协议。
func aiAgentWireMessages(messages []*schema.Message, responses bool) []map[string]any {
	result := []map[string]any{}
	for _, message := range messages {
		if responses && message.Role == schema.Tool {
			result = append(result, map[string]any{"type": "function_call_output", "call_id": message.ToolCallID, "output": message.Content})
			continue
		}
		images, _ := message.Extra["imageData"].([]string)
		wire := aiWireMessages([]AIMessage{{Role: string(message.Role), Content: message.Content, ImageData: images}}, responses)[0]
		if !responses {
			if len(message.ToolCalls) > 0 {
				wire["tool_calls"] = message.ToolCalls
			}
			if message.ToolCallID != "" {
				wire["tool_call_id"] = message.ToolCallID
			}
			result = append(result, wire)
		} else {
			if message.Content != "" || len(images) > 0 {
				result = append(result, wire)
			}
			for _, call := range message.ToolCalls {
				result = append(result, map[string]any{"type": "function_call", "call_id": call.ID, "name": call.Function.Name, "arguments": call.Function.Arguments})
			}
		}
	}
	return result
}
