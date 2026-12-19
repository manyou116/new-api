package controller

import (
	"maps"
	"math"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/billingexpr"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/expr-lang/expr/ast"
	"github.com/expr-lang/expr/parser"
	"github.com/gin-gonic/gin"
)

const halfPricePrefix = "ModelHalfPrice_"

func halfPriceKey(name string) string {
	return modelDisplayKey(halfPricePrefix, name)
}

type halfPriceRule struct {
	Enabled   bool     `json:"enabled"`
	Reference string   `json:"reference"`
	Groups    []string `json:"groups"`
	ExpiresAt int64    `json:"expires_at"`
}

func halfPriceFor(name string) halfPriceRule {
	key := halfPriceKey(name)
	common.OptionMapRWMutex.RLock()
	raw, exists := common.OptionMap[key]
	common.OptionMapRWMutex.RUnlock()
	if !exists && name == "gpt-6.3-astra" {
		return halfPriceRule{Enabled: true, Reference: "gpt-6.2-astra", Groups: []string{"default", "Codex-Plus", "Codex-Pro"}}
	}
	var rule halfPriceRule
	if exists && common.UnmarshalJsonStr(raw, &rule) != nil {
		return halfPriceRule{}
	}
	return rule
}

func (r halfPriceRule) active(now int64) bool {
	return r.Enabled && r.Reference != "" && (r.ExpiresAt == 0 || r.ExpiresAt > now)
}

func supportsPriceGroup(item model.Pricing, group string) bool {
	return group != "" && group != "auto" && group != "all" &&
		(slices.Contains(item.EnableGroup, group) || slices.Contains(item.EnableGroup, "all"))
}

// Recognize only complete token rate cards. A cheap sample alone cannot
// establish a discount for other contexts, cache prices or request modifiers.
func tokenRateCard(item model.Pricing, ratio float64) *contextRates {
	if item.BillingMode != "tiered_expr" || item.BillingUsageSchema != nil ||
		len(item.BillingPluginVariants) != 0 || len(item.BillingUsageExamples) != 0 ||
		ratio <= 0 || math.IsNaN(ratio) || math.IsInf(ratio, 0) {
		return nil
	}
	_, body := billingexpr.ParseExprVersion(item.BillingExpr)
	tree, err := parser.Parse(body)
	if err != nil {
		return nil
	}
	if call, ok := tree.Node.(*ast.CallNode); ok && call.Callee.String() == "tier" && len(call.Arguments) == 2 {
		prices := make(map[string]float64)
		if label, ok := call.Arguments[0].(*ast.StringNode); ok && label.Value != "" && collectLiteralTokenPrices(call.Arguments[1], ratio, prices) {
			return &contextRates{Within: prices}
		}
		return nil
	}
	card := explainContextRates(tree.Node, ratio)
	// The comparison UI shows one rate for the entire context band. A marginal
	// rate for excess tokens would be misleading there.
	if card == nil || card.ProgressiveInput {
		return nil
	}
	return card
}

func halfOfPrices(prices, reference map[string]float64) bool {
	if len(prices) != len(reference) || prices["p"] <= 0 || prices["c"] <= 0 {
		return false
	}
	for key, value := range prices {
		switch key {
		case "p", "c", "cr", "cc":
		default:
			return false
		}
		if value <= 0 || value*2 != reference[key] {
			return false
		}
	}
	return true
}

func isHalfPrice(current, reference *contextRates) bool {
	return current != nil && reference != nil && current.Threshold == reference.Threshold &&
		halfOfPrices(current.Within, reference.Within) &&
		(current.Threshold == 0 || halfOfPrices(current.Above, reference.Above))
}

type catalogPrice struct {
	model.Pricing
	DisplayName string         `json:"display_name"`
	HalfPrice   *halfPriceRule `json:"half_price,omitempty"`
}

// Only project eligible groups onto the viewer's filtered catalog. Never
// modify cached pricing or expose the administrator's full group list.
func catalogPrices(items []model.Pricing, ratios map[string]float64) []catalogPrice {
	result := make([]catalogPrice, len(items))
	index := make(map[string]int, len(items))
	for i, item := range items {
		result[i].Pricing = item
		result[i].DisplayName = modelDisplayName(item.ModelName)
		index[item.ModelName] = i
	}
	now := time.Now().Unix()
	for i, item := range items {
		rule := halfPriceFor(item.ModelName)
		j, ok := index[rule.Reference]
		if !ok || !rule.active(now) || !isHalfPrice(tokenRateCard(item, 1), tokenRateCard(items[j], 1)) {
			continue
		}
		rule.Groups = slices.DeleteFunc(rule.Groups, func(group string) bool {
			return !(ratios[group] > 0) || !supportsPriceGroup(item, group) || !supportsPriceGroup(items[j], group)
		})
		if len(rule.Groups) > 0 {
			result[i].HalfPrice = &rule
		}
	}
	return result
}

type halfPriceComparison struct {
	ReferenceDisplayName string        `json:"reference_display_name"`
	Reference            string        `json:"reference"`
	ExpiresAt            int64         `json:"expires_at"`
	Rates                *contextRates `json:"rates"`
}

func quoteHalfPrice(items []model.Pricing, item model.Pricing, group string, ratio float64) *halfPriceComparison {
	rule := halfPriceFor(item.ModelName)
	if !rule.active(time.Now().Unix()) || !slices.Contains(rule.Groups, group) || !supportsPriceGroup(item, group) {
		return nil
	}
	for _, peer := range items {
		if peer.ModelName == rule.Reference && supportsPriceGroup(peer, group) {
			rates := tokenRateCard(peer, ratio)
			if isHalfPrice(tokenRateCard(item, ratio), rates) {
				return &halfPriceComparison{Reference: rule.Reference, ReferenceDisplayName: modelDisplayName(rule.Reference), ExpiresAt: rule.ExpiresAt, Rates: rates}
			}
			break
		}
	}
	return nil
}

// The settings dialog previews saved prices, independently of unsaved billing edits.
func halfPriceCandidates(name string) map[string][]string {
	items := model.GetPricing()
	candidates := make(map[string][]string)
	idx := slices.IndexFunc(items, func(p model.Pricing) bool { return p.ModelName == name })
	if idx < 0 {
		return candidates
	}
	current := tokenRateCard(items[idx], 1)
	if current == nil {
		return candidates
	}
	ratios := ratio_setting.GetGroupRatioCopy()
	groups := slices.Sorted(maps.Keys(ratios))
	for _, peer := range items {
		if peer.ModelName == name || !isHalfPrice(current, tokenRateCard(peer, 1)) {
			continue
		}
		for _, group := range groups {
			if ratios[group] > 0 && supportsPriceGroup(items[idx], group) && supportsPriceGroup(peer, group) {
				candidates[peer.ModelName] = append(candidates[peer.ModelName], group)
			}
		}
	}
	return candidates
}

func GetModelHalfPrice(c *gin.Context) {
	name := c.Query("model")
	if strings.TrimSpace(name) == "" {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
		return
	}
	c.Header("Cache-Control", "private, no-store")
	common.ApiSuccess(c, gin.H{"rule": halfPriceFor(name), "candidates": halfPriceCandidates(name)})
}

func UpdateModelHalfPrice(c *gin.Context) {
	name := c.Query("model")
	var input struct {
		Enabled   *bool    `json:"enabled"`
		Reference string   `json:"reference"`
		Groups    []string `json:"groups"`
		ExpiresAt int64    `json:"expires_at"`
	}
	if strings.TrimSpace(name) == "" || len(name) > 512 || common.DecodeJson(c.Request.Body, &input) != nil || input.Enabled == nil ||
		len(input.Reference) > 512 || input.ExpiresAt < 0 || input.ExpiresAt > 253402300799 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
		return
	}
	rule := halfPriceFor(name)
	rule.Enabled = *input.Enabled
	if rule.Enabled {
		rule.Reference, rule.Groups, rule.ExpiresAt = input.Reference, input.Groups, input.ExpiresAt
		eligible := halfPriceCandidates(name)[rule.Reference]
		if !rule.active(time.Now().Unix()) || len(rule.Groups) == 0 || len(rule.Groups) > len(eligible) ||
			slices.ContainsFunc(rule.Groups, func(group string) bool { return !slices.Contains(eligible, group) }) {
			common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Check the comparison model, groups and end time."))
			return
		}
		slices.Sort(rule.Groups)
		rule.Groups = slices.Compact(rule.Groups)
	}
	raw, err := common.Marshal(rule)
	if err == nil {
		err = model.UpdateOption(halfPriceKey(name), string(raw))
	}
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, rule)
}
