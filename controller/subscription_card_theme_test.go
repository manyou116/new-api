package controller

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

// Exact SubscriptionPlan schema from the latest locally available release v1.0.0-rc.45.
type cardThemeReleasedPlan struct {
	Id int `json:"id"`

	Title    string `json:"title" gorm:"type:varchar(128);not null"`
	Subtitle string `json:"subtitle" gorm:"type:varchar(255);default:''"`

	// Display money amount (follow existing code style: float64 for money)
	PriceAmount float64 `json:"price_amount" gorm:"type:decimal(10,6);not null;default:0"`
	Currency    string  `json:"currency" gorm:"type:varchar(8);not null;default:'USD'"`

	DurationUnit  string `json:"duration_unit" gorm:"type:varchar(16);not null;default:'month'"`
	DurationValue int    `json:"duration_value" gorm:"type:int;not null;default:1"`
	CustomSeconds int64  `json:"custom_seconds" gorm:"type:bigint;not null;default:0"`

	Enabled   bool `json:"enabled" gorm:"default:true"`
	SortOrder int  `json:"sort_order" gorm:"type:int;default:0"`

	AllowBalancePay *bool `json:"allow_balance_pay"`

	// Allow falling back to wallet balance after subscription quota is exhausted (empty = true)
	AllowWalletOverflow *bool `json:"allow_wallet_overflow"`

	StripePriceId         string `json:"stripe_price_id" gorm:"type:varchar(128);default:''"`
	CreemProductId        string `json:"creem_product_id" gorm:"type:varchar(128);default:''"`
	WaffoPancakeProductId string `json:"waffo_pancake_product_id" gorm:"type:varchar(128);default:''"`

	// Max purchases per user (0 = unlimited)
	MaxPurchasePerUser int `json:"max_purchase_per_user" gorm:"type:int;default:0"`

	// Upgrade user group after purchase (empty = no change)
	UpgradeGroup string `json:"upgrade_group" gorm:"type:varchar(64);default:''"`

	// Downgrade user group on expiry (empty = revert to the group held before purchase)
	DowngradeGroup string `json:"downgrade_group" gorm:"type:varchar(64);default:''"`

	// Total quota (amount in quota units, 0 = unlimited)
	TotalAmount int64 `json:"total_amount" gorm:"type:bigint;not null;default:0"`

	// Quota reset period for plan
	QuotaResetPeriod        string `json:"quota_reset_period" gorm:"type:varchar(16);default:'never'"`
	QuotaResetCustomSeconds int64  `json:"quota_reset_custom_seconds" gorm:"type:bigint;default:0"`

	CreatedAt int64 `json:"created_at" gorm:"bigint"`
	UpdatedAt int64 `json:"updated_at" gorm:"bigint"`
}

func TestSubscriptionCardThemePersistence(t *testing.T) {
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(dialect, func(t *testing.T) {
			var dialector gorm.Dialector
			switch dialect {
			case "sqlite":
				dialector = sqlite.Open(":memory:")
			case "mysql":
				dsn := os.Getenv("CARD_THEME_MYSQL_DSN")
				if dsn == "" {
					t.Skip("CARD_THEME_MYSQL_DSN not configured")
				}
				dialector = mysql.Open(dsn)
			case "postgres":
				dsn := os.Getenv("CARD_THEME_POSTGRES_DSN")
				if dsn == "" {
					t.Skip("CARD_THEME_POSTGRES_DSN not configured")
				}
				dialector = postgres.New(postgres.Config{DSN: dsn, PreferSimpleProtocol: true})
			}
			db, err := gorm.Open(dialector, &gorm.Config{})
			require.NoError(t, err)
			sqlDB, err := db.DB()
			require.NoError(t, err)
			t.Cleanup(func() { _ = sqlDB.Close() })
			// Environment DSNs must point at disposable dedicated test databases.
			previousDB := model.DB
			model.DB = db
			t.Cleanup(func() { model.DB = previousDB })
			setPublicPlanCompliance(t, true)
			gin.SetMode(gin.TestMode)
			for _, upgraded := range []bool{false, true} {
				t.Run(strconv.FormatBool(upgraded), func(t *testing.T) {
					require.NoError(t, db.Migrator().DropTable(&model.UserSubscription{}, &model.SubscriptionPlan{}))
					if upgraded {
						require.NoError(t, db.Table("subscription_plans").AutoMigrate(&cardThemeReleasedPlan{}))
						require.NoError(t, db.Table("subscription_plans").Create(&cardThemeReleasedPlan{Id: 80, Title: "Existing card", PriceAmount: 12.5, Currency: "USD", TotalAmount: 5000000, DurationUnit: "day", DurationValue: 30, Enabled: true}).Error)
					}
					for range 2 {
						require.NoError(t, db.AutoMigrate(&model.SubscriptionPlan{}, &model.UserSubscription{}))
					}
					if upgraded {
						var old model.SubscriptionPlan
						require.NoError(t, db.First(&old, 80).Error)
						assert.Equal(t, "Existing card", old.Title)
						assert.Equal(t, 12.5, old.PriceAmount)
						assert.Equal(t, int64(5000000), old.TotalAmount)
						assert.Nil(t, old.CardTheme)
					}
					payload := map[string]any{"title": "Card", "price_amount": 1, "currency": "USD", "duration_unit": "day", "duration_value": 1, "total_amount": 5000000, "enabled": true, "card_theme": "cobalt"}
					response := callCardThemeHandler(t, AdminCreateSubscriptionPlan, "", payload)
					require.True(t, response.Success, response.Message)
					var created model.SubscriptionPlan
					require.NoError(t, common.Unmarshal(response.Data, &created))
					require.NotNil(t, created.CardTheme)
					assert.Equal(t, "cobalt", *created.CardTheme)
					// Cache a plan before editing: the existing invalidation must expose the new theme.
					cached, err := model.GetSubscriptionPlanById(created.Id)
					require.NoError(t, err)
					assert.Equal(t, "cobalt", *cached.CardTheme)
					scope := model.UserSubscription{PlanId: created.Id, UserId: 188, AllowedTokenGroups: "legacy", AllowWalletOverflow: false, Status: "active", EndTime: common.GetTimestamp() + 3600}
					require.NoError(t, db.Create(&scope).Error)
					themeOnly := map[string]any{"card_theme": "sage", "updated_at": created.UpdatedAt}
					require.True(t, callCardThemeHandler(t, AdminUpdateSubscriptionPlan, strconv.Itoa(created.Id), themeOnly).Success)
					require.False(t, callCardThemeHandler(t, AdminUpdateSubscriptionPlan, strconv.Itoa(created.Id), themeOnly).Success)
					var after model.UserSubscription
					require.NoError(t, db.First(&after, scope.Id).Error)
					assert.Equal(t, "legacy", after.AllowedTokenGroups)
					assert.False(t, after.AllowWalletOverflow)
					require.NoError(t, db.Delete(&scope).Error)
					cached, err = model.GetSubscriptionPlanById(created.Id)
					require.NoError(t, err)
					assert.Equal(t, "sage", *cached.CardTheme)
					// An older admin omits this field: preserve the operator's selection.
					delete(payload, "card_theme")
					require.True(t, callCardThemeHandler(t, AdminUpdateSubscriptionPlan, strconv.Itoa(created.Id), payload).Success)
					var saved model.SubscriptionPlan
					require.NoError(t, db.First(&saved, created.Id).Error)
					assert.Equal(t, "sage", *saved.CardTheme)
					for _, theme := range []string{"sand", "graphite", "auto", ""} {
						payload["card_theme"] = theme
						require.True(t, callCardThemeHandler(t, AdminUpdateSubscriptionPlan, strconv.Itoa(created.Id), payload).Success)
						require.NoError(t, db.First(&saved, created.Id).Error)
						assert.Equal(t, theme, *saved.CardTheme)
					}
					payload["card_theme"] = "url(javascript:bad)"
					assert.False(t, callCardThemeHandler(t, AdminUpdateSubscriptionPlan, strconv.Itoa(created.Id), payload).Success)
					assert.False(t, callCardThemeHandler(t, AdminCreateSubscriptionPlan, "", payload).Success)
					payload["card_theme"] = "cobalt"
					require.True(t, callCardThemeHandler(t, AdminUpdateSubscriptionPlan, strconv.Itoa(created.Id), payload).Success)
					_, public := requestPublicSubscriptionPlans(t)
					require.True(t, public.Success)
					found := false
					for _, p := range public.Data {
						if p.Id == created.Id {
							require.NotNil(t, p.CardTheme)
							assert.Equal(t, "cobalt", *p.CardTheme)
							found = true
						}
					}
					assert.True(t, found)
					require.NoError(t, db.Create(&model.UserSubscription{UserId: 7, PlanId: created.Id, Status: "active", EndTime: common.GetTimestamp() + 3600, AmountTotal: 5000000, AmountUsed: 700000}).Error)
					require.NoError(t, db.Model(&model.SubscriptionPlan{}).Where("id = ?", created.Id).Update("enabled", false).Error)
					summaries, err := model.GetAllUserSubscriptions(7)
					require.NoError(t, err)
					require.Len(t, summaries, 1)
					assert.Equal(t, "cobalt", *summaries[0].CardTheme)
					assert.Equal(t, int64(700000), summaries[0].Subscription.AmountUsed)
					// Migration reruns preserve saved presentation and subscription balances.
					require.NoError(t, db.AutoMigrate(&model.SubscriptionPlan{}, &model.UserSubscription{}))
					require.NoError(t, db.First(&saved, created.Id).Error)
					assert.Equal(t, "cobalt", *saved.CardTheme)
				})
			}
			var version string
			query := "SELECT version()"
			if dialect == "sqlite" {
				query = "SELECT sqlite_version()"
			}
			require.NoError(t, db.Raw(query).Scan(&version).Error)
			t.Log("verified database", dialect, version)
		})
	}
}

type cardThemeResponse struct {
	Success bool   `json:"success"`
	Message string `json:"message"`
	Data    []byte `json:"-"`
}

func callCardThemeHandler(t *testing.T, handler gin.HandlerFunc, id string, plan map[string]any) cardThemeResponse {
	t.Helper()
	body, err := common.Marshal(map[string]any{"plan": plan})
	require.NoError(t, err)
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(body))
	c.Request.Header.Set("Content-Type", "application/json")
	c.Params = gin.Params{{Key: "id", Value: id}}
	handler(c)
	var envelope struct {
		Success bool   `json:"success"`
		Message string `json:"message"`
		Data    any    `json:"data"`
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &envelope))
	data, err := common.Marshal(envelope.Data)
	require.NoError(t, err)
	return cardThemeResponse{Success: envelope.Success, Message: envelope.Message, Data: data}
}
