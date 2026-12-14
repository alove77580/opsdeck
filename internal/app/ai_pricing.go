// 作者：Lethe；创建日期：2026-10-29。
package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"html"
	"io"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

type aiBilling struct {
	ModelElapsedMS  int64    // 本轮所有模型请求的累计耗时，不包括工具执行
	Cost            *float64 // 上游明确返回的本轮费用，零也是有效值
	Currency        string   // 上游费用币种，缺失时保持未知
	CachedInput     *int64   // 本轮命中输入缓存的 Token 数
	CacheWriteInput *int64   // 本轮写入缓存的输入 Token 数
}

type aiPriceCacheEntry struct {
	Models  map[string]AIModel // 当前地址与密钥权限对应的自动价格
	Expires time.Time          // 成功缓存半小时，失败缓存一分钟
}

var aiPriceCache = struct {
	sync.Mutex
	Entries map[string]aiPriceCacheEntry
}{Entries: map[string]aiPriceCacheEntry{}}

func aiPriceCacheKey(base, key string) string {
	sum := sha256.Sum256([]byte(base + "\x00" + key))
	return hex.EncodeToString(sum[:])
}

func aiCachedPrices(base, key string) (map[string]AIModel, bool) {
	aiPriceCache.Lock()
	defer aiPriceCache.Unlock()
	entry, ok := aiPriceCache.Entries[aiPriceCacheKey(base, key)]
	return entry.Models, ok && time.Now().Before(entry.Expires)
}

func aiStorePrices(base, key string, models map[string]AIModel) {
	aiPriceCache.Lock()
	defer aiPriceCache.Unlock()
	for cacheKey, entry := range aiPriceCache.Entries {
		if time.Now().After(entry.Expires) {
			delete(aiPriceCache.Entries, cacheKey)
		}
	}
	if len(aiPriceCache.Entries) >= 128 {
		for cacheKey := range aiPriceCache.Entries {
			delete(aiPriceCache.Entries, cacheKey)
			break
		}
	}
	ttl := 30 * time.Minute
	if len(models) == 0 {
		ttl = time.Minute
	}
	aiPriceCache.Entries[aiPriceCacheKey(base, key)] = aiPriceCacheEntry{Models: models, Expires: time.Now().Add(ttl)}
}

func aiPriceNumber(raw json.RawMessage) *float64 {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	var value float64
	if json.Unmarshal(raw, &value) != nil {
		var text string
		if json.Unmarshal(raw, &text) != nil {
			return nil
		}
		parsed, err := strconv.ParseFloat(text, 64)
		if err != nil {
			return nil
		}
		value = parsed
	}
	if math.IsNaN(value) || math.IsInf(value, 0) || value < 0 || value > 1e9 {
		return nil
	}
	return &value
}

var aiPriceCurrencyCode = regexp.MustCompile(`^[A-Z]{3}$`)

func aiPriceCurrency(value string) string {
	value = strings.ToUpper(strings.TrimSpace(value))
	if aiPriceCurrencyCode.MatchString(value) {
		return value
	}
	return ""
}

func aiProviderHost(base, host string) bool {
	u, err := url.Parse(base)
	return err == nil && u.Scheme == "https" && strings.EqualFold(u.Hostname(), host) && (u.Port() == "" || u.Port() == "443")
}

// 只识别有明确单位的定价结构；不能把任意名为 price 的字段猜成每百万 Token 单价。
func aiPricesFromModels(raw []byte, base string) map[string]AIModel {
	var response struct {
		Data []struct {
			ID      string                     `json:"id"`      // 模型编号
			Pricing map[string]json.RawMessage `json:"pricing"` // 上游定价结构
		} `json:"data"` // 模型列表
	}
	result := map[string]AIModel{}
	if json.Unmarshal(raw, &response) != nil {
		return result
	}
	now := time.Now()
	for _, item := range response.Data {
		if item.ID == "" || len(item.ID) > 256 || len(result) >= 2000 {
			continue
		}
		pricing := item.Pricing
		var currency, unit string
		_ = json.Unmarshal(pricing["currency"], &currency)
		_ = json.Unmarshal(pricing["unit"], &unit)
		currency = aiPriceCurrency(currency)
		if currency == "" && aiProviderHost(base, "openrouter.ai") {
			currency = "USD"
		}
		multiplier := 1e6
		if unit == "per_million_tokens" {
			multiplier = 1
		}
		if currency == "" || (unit != "per_token" && unit != "per_million_tokens" && !(unit == "" && aiProviderHost(base, "openrouter.ai"))) {
			continue
		}
		// 条件覆盖、图像和独立推理计费不适合用两项基础 Token 单价近似，等待上游返回本轮费用。
		if overrides := strings.TrimSpace(string(pricing["overrides"])); overrides != "" && overrides != "[]" && overrides != "null" {
			continue
		}
		unsupported := false
		for _, name := range []string{"image", "image_output", "web_search", "internal_reasoning", "audio", "audio_output", "discount"} {
			if value := aiPriceNumber(pricing[name]); value != nil && *value > 0 {
				unsupported = true
			}
		}
		if unsupported {
			continue
		}
		model := AIModel{ID: item.ID, Currency: currency, PriceSource: "upstream_models", PriceUpdatedAt: &now}
		model.InputPrice, model.OutputPrice = aiPriceNumber(pricing["prompt"]), aiPriceNumber(pricing["completion"])
		if model.InputPrice == nil || model.OutputPrice == nil {
			continue
		}
		for _, name := range []string{"input_cache_read", "input_cache_write", "request"} {
			if raw := strings.TrimSpace(string(pricing[name])); raw != "" && raw != "null" && aiPriceNumber(pricing[name]) == nil {
				unsupported = true
			}
		}
		if unsupported {
			continue
		}
		model.CachedInputPrice = aiPriceNumber(pricing["input_cache_read"])
		model.CacheWritePrice = aiPriceNumber(pricing["input_cache_write"])
		model.RequestPrice = aiPriceNumber(pricing["request"])
		valid := true
		for _, price := range []**float64{&model.InputPrice, &model.OutputPrice, &model.CachedInputPrice, &model.CacheWritePrice} {
			if *price != nil {
				value := **price * multiplier
				if value > 1e9 {
					valid = false
				}
				*price = &value
			}
		}
		if valid {
			result[item.ID] = model
		}
	}
	return result
}

const aiDeepSeekPricingURL = "https://api-docs.deepseek.com/quick_start/pricing"

var aiPricingRows = regexp.MustCompile(`(?is)<tr\b[^>]*>(.*?)</tr>`)
var aiPricingCells = regexp.MustCompile(`(?is)<t[dh]\b([^>]*)>(.*?)</t[dh]>`)
var aiPricingRowspan = regexp.MustCompile(`(?i)rowspan\s*=\s*["']?(\d+)`)
var aiPricingColspan = regexp.MustCompile(`(?i)colspan\s*=\s*["']?(\d+)`)
var aiPricingTags = regexp.MustCompile(`(?is)<[^>]*>`)
var aiPricingSup = regexp.MustCompile(`(?is)<sup\b[^>]*>.*?</sup>`)
var aiPricingModelID = regexp.MustCompile(`^deepseek-[a-z0-9.-]+$`)
var aiPricingUSD = regexp.MustCompile(`^\$\s*([0-9]+(?:\.[0-9]+)?)$`)

// 展开官方价格表中的合并单元格，保留模型与缓存、峰谷档位的对应关系。
func aiDeepSeekPrices(raw string) map[string]AIModel {
	type span struct {
		text      string
		remaining int
	}
	active := map[int]span{}
	models := map[int]string{}
	result := map[string]AIModel{}
	now := time.Now()
	for _, row := range aiPricingRows.FindAllStringSubmatch(raw, 100) {
		cells := map[int]string{}
		for column, item := range active {
			cells[column] = item.text
			item.remaining--
			if item.remaining <= 0 {
				delete(active, column)
			} else {
				active[column] = item
			}
		}
		column := 0
		for _, cell := range aiPricingCells.FindAllStringSubmatch(row[1], 30) {
			for {
				if _, exists := cells[column]; !exists {
					break
				}
				column++
			}
			text := strings.Join(strings.Fields(html.UnescapeString(aiPricingTags.ReplaceAllString(aiPricingSup.ReplaceAllString(cell[2], ""), " "))), " ")
			rows, columns := 1, 1
			if match := aiPricingRowspan.FindStringSubmatch(cell[1]); len(match) > 1 {
				rows, _ = strconv.Atoi(match[1])
			}
			if match := aiPricingColspan.FindStringSubmatch(cell[1]); len(match) > 1 {
				columns, _ = strconv.Atoi(match[1])
			}
			if rows < 1 || rows > 20 || columns < 1 || columns > 20 {
				return map[string]AIModel{}
			}
			for i := 0; i < columns; i++ {
				cells[column+i] = text
				if rows > 1 {
					active[column+i] = span{text: text, remaining: rows - 1}
				}
			}
			column += columns
		}
		if strings.EqualFold(cells[0], "MODEL") {
			for index, name := range cells {
				if aiPricingModelID.MatchString(name) {
					models[index] = name
				}
			}
			continue
		}
		if len(models) == 0 {
			continue
		}
		first := 100
		for index := range models {
			if index < first {
				first = index
			}
		}
		labels := []string{}
		for index := 0; index < first; index++ {
			labels = append(labels, cells[index])
		}
		label := strings.ToUpper(strings.Join(labels, " "))
		if !strings.Contains(label, "1M") || !strings.Contains(label, "TOKENS") {
			continue
		}
		for index, name := range models {
			match := aiPricingUSD.FindStringSubmatch(cells[index])
			if len(match) != 2 {
				continue
			}
			value, err := strconv.ParseFloat(match[1], 64)
			if err != nil || value < 0 || value > 1e9 {
				continue
			}
			model := result[name]
			model.ID, model.Currency, model.PriceSource, model.PriceUpdatedAt = name, "USD", "deepseek_official", &now
			minimum := strings.Contains(label, "OFF-PEAK")
			switch {
			case strings.Contains(label, "CACHE HIT"):
				if minimum {
					model.CachedInputPriceMin = &value
				} else {
					model.CachedInputPrice = &value
				}
			case strings.Contains(label, "CACHE MISS"):
				if minimum {
					model.InputPriceMin = &value
				} else {
					model.InputPrice = &value
				}
			case strings.Contains(label, "OUTPUT TOKENS"):
				if minimum {
					model.OutputPriceMin = &value
				} else {
					model.OutputPrice = &value
				}
			default:
				continue
			}
			result[name] = model
		}
	}
	for name, model := range result {
		if model.InputPrice == nil || model.OutputPrice == nil {
			delete(result, name)
		}
	}
	return result
}

func aiLoadPrices(ctx context.Context, provider AIProvider, key string, modelsRaw []byte) map[string]AIModel {
	if modelsRaw == nil {
		if cached, ok := aiCachedPrices(provider.BaseURL, key); ok {
			return cached
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	if modelsRaw == nil {
		modelsRaw, _ = aiRequest(ctx, provider.BaseURL+"/models", key, nil)
	}
	models := aiPricesFromModels(modelsRaw, provider.BaseURL)
	if aiProviderHost(provider.BaseURL, "api.deepseek.com") {
		// 公开文档请求绝不携带用户密钥，不把官方价套用到同名模型的中转地址。
		req, _ := http.NewRequestWithContext(ctx, "GET", aiDeepSeekPricingURL, nil)
		client := &http.Client{Transport: outboundTransport(), CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		defer client.CloseIdleConnections()
		if response, err := client.Do(req); err == nil {
			if response.StatusCode == http.StatusOK {
				if raw, err := io.ReadAll(io.LimitReader(response.Body, (2<<20)+1)); err == nil && len(raw) <= 2<<20 {
					for id, model := range aiDeepSeekPrices(string(raw)) {
						if _, exists := models[id]; !exists {
							models[id] = model
						}
					}
				}
			}
			response.Body.Close()
		}
	}
	aiStorePrices(provider.BaseURL, key, models)
	return models
}

func aiReadBilling(raw []byte, base string) *aiBilling {
	var response struct {
		Currency string `json:"currency"` // 响应声明的费用币种
		Usage    struct {
			Cost          json.RawMessage `json:"cost"`                    // 上游本轮费用
			Currency      string          `json:"currency"`                // 用量对象声明的币种
			CostCurrency  string          `json:"cost_currency"`           // 部分兼容网关声明的费用币种
			CacheHit      *int64          `json:"prompt_cache_hit_tokens"` // DeepSeek 缓存命中用量
			PromptDetails struct {
				Cached  *int64 `json:"cached_tokens"`      // 命中输入缓存的用量
				Written *int64 `json:"cache_write_tokens"` // 写入输入缓存的用量
			} `json:"prompt_tokens_details"` // 聊天接口输入用量明细
			InputDetails struct {
				Cached *int64 `json:"cached_tokens"` // Responses 输入缓存命中用量
			} `json:"input_tokens_details"` // Responses 输入用量明细
		} `json:"usage"` // 上游返回的费用和缓存用量
	}
	if json.Unmarshal(raw, &response) != nil {
		return nil
	}
	billing := &aiBilling{Cost: aiPriceNumber(response.Usage.Cost), CachedInput: response.Usage.CacheHit, CacheWriteInput: response.Usage.PromptDetails.Written}
	for _, currency := range []string{response.Usage.Currency, response.Usage.CostCurrency, response.Currency} {
		if billing.Currency = aiPriceCurrency(currency); billing.Currency != "" {
			break
		}
	}
	if billing.Currency == "" && aiProviderHost(base, "openrouter.ai") {
		billing.Currency = "USD"
	}
	if billing.CachedInput == nil {
		billing.CachedInput = response.Usage.PromptDetails.Cached
	}
	if billing.CachedInput == nil {
		billing.CachedInput = response.Usage.InputDetails.Cached
	}
	for _, count := range []**int64{&billing.CachedInput, &billing.CacheWriteInput} {
		if *count != nil && (**count < 0 || **count > 1e12) {
			*count = nil
		}
	}
	return billing
}

func aiApplyBilling(record *AIRecord, billing *aiBilling, model AIModel) {
	// 新请求不再沿用旧版手工价格，即使上游暂时没有报价也不能误标为自动估算。
	record.InputPrice, record.OutputPrice, record.Currency = model.InputPrice, model.OutputPrice, model.Currency
	record.EstimatedCost, record.EstimatedCostMin, record.CostSource, record.PriceSource = nil, nil, "", model.PriceSource
	if billing != nil && billing.Cost != nil {
		record.EstimatedCost, record.Currency, record.CostSource = billing.Cost, billing.Currency, "upstream"
		return
	}
	if model.PriceSource == "" || model.Currency == "" || model.InputPrice == nil || model.OutputPrice == nil || record.InputTokens == nil || record.OutputTokens == nil {
		return
	}
	input, output := float64(*record.InputTokens), float64(*record.OutputTokens)
	lowInput, lowOutput := *model.InputPrice, *model.OutputPrice
	if model.InputPriceMin != nil {
		lowInput = *model.InputPriceMin
	}
	if model.OutputPriceMin != nil {
		lowOutput = *model.OutputPriceMin
	}
	low, high := input*lowInput, input**model.InputPrice
	if billing != nil && billing.CachedInput != nil {
		if *billing.CachedInput > *record.InputTokens {
			return
		}
		cached := float64(*billing.CachedInput)
		if cached > 0 && model.CachedInputPrice == nil {
			return
		}
		if model.CachedInputPrice != nil {
			lowCache := *model.CachedInputPrice
			if model.CachedInputPriceMin != nil {
				lowCache = *model.CachedInputPriceMin
			}
			low = (input-cached)*lowInput + cached*lowCache
			high = (input-cached)**model.InputPrice + cached**model.CachedInputPrice
		}
	} else if model.CachedInputPrice != nil {
		lowCache := *model.CachedInputPrice
		if model.CachedInputPriceMin != nil {
			lowCache = *model.CachedInputPriceMin
		}
		low = input * math.Min(lowInput, lowCache)
		high = input * math.Max(*model.InputPrice, *model.CachedInputPrice)
	}
	if billing != nil && billing.CacheWriteInput != nil && *billing.CacheWriteInput > 0 {
		written := *billing.CacheWriteInput
		if written > *record.InputTokens || model.CacheWritePrice == nil {
			return
		}
		if billing.CachedInput != nil && written > *record.InputTokens-*billing.CachedInput {
			return
		}
		// 对缓存写入采用包含写入价的区间，避免把基础价当作确切扣费。
		low = math.Min(low, input*math.Min(lowInput, *model.CacheWritePrice))
		high = math.Max(high, input*math.Max(*model.InputPrice, *model.CacheWritePrice))
	} else if model.CacheWritePrice != nil && (billing == nil || billing.CacheWriteInput == nil) {
		low = math.Min(low, input*math.Min(lowInput, *model.CacheWritePrice))
		high = math.Max(high, input*math.Max(*model.InputPrice, *model.CacheWritePrice))
	}
	low = (low + output*lowOutput) / 1e6
	high = (high + output**model.OutputPrice) / 1e6
	if model.RequestPrice != nil {
		low += *model.RequestPrice
		high += *model.RequestPrice
	}
	if math.IsNaN(low) || math.IsNaN(high) || math.IsInf(low, 0) || math.IsInf(high, 0) || low < 0 || high < low {
		return
	}
	record.EstimatedCost, record.CostSource = &high, "auto_pricing"
	if high-low > 1e-12 {
		record.EstimatedCostMin = &low
	}
}
