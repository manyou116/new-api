package controller

import (
	"encoding/hex"
	"net/http"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
)

// Option keys are exact, even on case-insensitive databases. Do not interpret
// dots, slashes, or provider prefixes as option paths.
const displayNamePrefix = "ModelDisplayName_"

func modelDisplayKey(name string) string {
	return displayNamePrefix + hex.EncodeToString(common.Sha256Raw([]byte(name)))
}

// Keep retired promotion settings out of the general options API.
func isModelDisplayOption(key string) bool {
	return strings.HasPrefix(key, displayNamePrefix) || strings.HasPrefix(key, "ModelHalfPrice_")
}

var (
	gptDisplayPattern       = regexp.MustCompile(`^gpt-(image-)?([0-9]+(?:\.[0-9]+)*o?)(?:-(astra|terra|sol|luna|sunburst|flare|mini|nano|pro|codex))?$`)
	claudeDisplayPattern    = regexp.MustCompile(`^claude-(opus|sonnet|haiku)-([0-9]+)(?:[.-]([0-9]{1,2}))?$`)
	versionedDisplayPattern = regexp.MustCompile(`^(grok|glm)-([0-9]+(?:\.[0-9]+)*)$`)
	deepSeekDisplayPattern  = regexp.MustCompile(`^deepseek-(?:v([0-9]+(?:\.[0-9]+)*)-)?(flash|pro|chat|reasoner)$`)
)

// Only prettify complete, recognized IDs. Keep private aliases, snapshots and
// provider-qualified names intact instead of silently dropping their suffixes.
func automaticModelName(id string) string {
	if m := gptDisplayPattern.FindStringSubmatch(id); m != nil {
		label := "GPT-" + m[2]
		if m[1] != "" {
			label = "GPT Image " + m[2]
		}
		if m[3] != "" {
			label += " " + strings.ToUpper(m[3][:1]) + m[3][1:]
		}
		return label
	}
	if m := claudeDisplayPattern.FindStringSubmatch(id); m != nil {
		label := "Claude " + strings.ToUpper(m[1][:1]) + m[1][1:] + " " + m[2]
		if m[3] != "" {
			label += "." + m[3]
		}
		return label
	}
	if m := versionedDisplayPattern.FindStringSubmatch(id); m != nil {
		if m[1] == "glm" {
			return "GLM-" + m[2]
		}
		return "Grok " + m[2]
	}
	if m := deepSeekDisplayPattern.FindStringSubmatch(id); m != nil {
		label := "DeepSeek"
		if m[1] != "" {
			label += " V" + m[1]
		}
		return label + " " + strings.ToUpper(m[2][:1]) + m[2][1:]
	}
	if id == "codex-auto-review" {
		return "Codex Auto Review"
	}
	return id
}

func customModelName(id string) string {
	key := modelDisplayKey(id)
	common.OptionMapRWMutex.RLock()
	defer common.OptionMapRWMutex.RUnlock()
	return common.OptionMap[key]
}

func modelDisplayName(id string) string {
	if label := customModelName(id); label != "" {
		return label
	}
	return automaticModelName(id)
}

func GetModelDisplayName(c *gin.Context) {
	id := c.Query("model")
	if strings.TrimSpace(id) == "" || len(id) > 512 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
		return
	}
	c.Header("Cache-Control", "private, no-store")
	common.ApiSuccess(c, gin.H{"display_name": customModelName(id), "automatic_name": automaticModelName(id)})
}

func UpdateModelDisplayName(c *gin.Context) {
	id := c.Query("model")
	var input struct {
		DisplayName *string `json:"display_name"`
	}
	if strings.TrimSpace(id) == "" || len(id) > 512 || common.DecodeJson(c.Request.Body, &input) != nil || input.DisplayName == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
		return
	}
	label := strings.TrimSpace(*input.DisplayName)
	if utf8.RuneCountInString(label) > 80 || strings.ContainsFunc(label, func(r rune) bool {
		return unicode.IsControl(r) || unicode.In(r, unicode.Cf, unicode.Zl, unicode.Zp)
	}) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
		return
	}
	if err := model.UpdateOption(modelDisplayKey(id), label); err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, gin.H{"display_name": label, "automatic_name": automaticModelName(id)})
}

type catalogPrice struct {
	model.Pricing
	DisplayName string `json:"display_name"`
}

func catalogPrices(items []model.Pricing) []catalogPrice {
	result := make([]catalogPrice, len(items))
	for i, item := range items {
		result[i] = catalogPrice{Pricing: item, DisplayName: modelDisplayName(item.ModelName)}
	}
	return result
}
