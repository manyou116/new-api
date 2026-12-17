package service

import (
	"errors"
	"fmt"
	"net/http"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/gin-gonic/gin"
)

const (
	BillingSourceWallet       = "wallet"
	BillingSourceSubscription = "subscription"

	forceImmediateQuotaBillingKey = "force_immediate_quota_billing"
	durableAsyncBillingKey        = "durable_async_billing"
)

func SetDurableAsyncBilling(c *gin.Context) {
	if c != nil {
		c.Set(durableAsyncBillingKey, true)
		c.Set(forceImmediateQuotaBillingKey, true)
	}
}

func UsesDurableAsyncBilling(c *gin.Context) bool {
	return c != nil && c.GetBool(durableAsyncBillingKey)
}

// 会话已存在时（任务重试换到另一个渠道）把预扣补到 preConsumedQuota，
// 和首次预扣一样必须由余额覆盖。
func PreConsumeBilling(c *gin.Context, preConsumedQuota int, relayInfo *relaycommon.RelayInfo) *types.NewAPIError {
	if relayInfo != nil && relayInfo.QuotaClamp != nil {
		return types.NewErrorWithStatusCode(
			relayInfo.QuotaClamp,
			types.ErrorCodeModelPriceError,
			http.StatusBadRequest,
			types.ErrOptionWithSkipRetry(),
		)
	}
	if preConsumedQuota < 0 {
		return types.NewErrorWithStatusCode(
			fmt.Errorf("pre-consume quota cannot be negative: %d", preConsumedQuota),
			types.ErrorCodeModelPriceError,
			http.StatusBadRequest,
			types.ErrOptionWithSkipRetry(),
		)
	}
	if relayInfo != nil && relayInfo.Billing == nil {
		if studio := StudioBillingFor(c); studio != nil {
			studio.Bind(relayInfo)
		}
	}
	if relayInfo != nil && relayInfo.Billing != nil {
		if err := ValidateBillingGroup(relayInfo); err != nil {
			return types.NewErrorWithStatusCode(err, types.ErrorCodeInsufficientUserQuota, http.StatusForbidden, types.ErrOptionWithSkipRetry())
		}
		if err := relayInfo.Billing.ReserveBeforeSubmit(preConsumedQuota); err != nil {
			var apiErr *types.NewAPIError
			if errors.As(err, &apiErr) {
				return apiErr
			}
			return types.NewErrorWithStatusCode(err, types.ErrorCodeInsufficientUserQuota, http.StatusForbidden, types.ErrOptionWithSkipRetry())
		}
		return nil
	}
	session, apiErr := NewBillingSession(c, relayInfo, preConsumedQuota)
	if apiErr != nil {
		return apiErr
	}
	relayInfo.Billing = session
	return nil
}

// SettleBilling 执行计费结算。如果 RelayInfo 上有 BillingSession 则通过 session 结算，
// 否则回退到旧的 PostConsumeQuota 路径（兼容按次计费等场景）。
func SettleBilling(ctx *gin.Context, relayInfo *relaycommon.RelayInfo, actualQuota int) error {
	if relayInfo.Billing != nil {
		preConsumed := relayInfo.Billing.GetPreConsumedQuota()
		delta := actualQuota - preConsumed

		if delta > 0 {
			logger.LogInfo(ctx, common.LogText("charging the difference after pre-consume: %s (actual %s, pre-consumed %s)",
				logger.FormatQuota(delta),
				logger.FormatQuota(actualQuota),
				logger.FormatQuota(preConsumed),
			))
		} else if delta < 0 {
			logger.LogInfo(ctx, common.LogText("refunding the difference after pre-consume: %s (actual %s, pre-consumed %s)",
				logger.FormatQuota(-delta),
				logger.FormatQuota(actualQuota),
				logger.FormatQuota(preConsumed),
			))
		} else {
			logger.LogInfo(ctx, common.LogText("pre-consumed quota matches the actual quota, no adjustment: %s (per-request billing)",
				logger.FormatQuota(actualQuota),
			))
		}

		if err := relayInfo.Billing.Settle(actualQuota); err != nil {
			return err
		}

		// 发送额度通知（订阅计费使用订阅剩余额度）
		if actualQuota != 0 && StudioBillingFor(ctx) == nil {
			if relayInfo.BillingSource == BillingSourceSubscription {
				checkAndSendSubscriptionQuotaNotify(relayInfo)
			} else {
				checkAndSendQuotaNotify(relayInfo)
			}
		}
		return nil
	}

	// 回退：无 BillingSession 时使用旧路径
	quotaDelta := actualQuota - relayInfo.FinalPreConsumedQuota
	if quotaDelta != 0 {
		if err := PostConsumeQuota(relayInfo, quotaDelta, relayInfo.FinalPreConsumedQuota, true); err != nil {
			return err
		}
	}
	return nil
}

// StudioBilling owns the durable reservation for exactly one claimed task.
// Reservation increases commit with the task. Final charges are applied only
// by FinalizeImageStudioTask, in the transaction that publishes the asset.
type StudioBilling struct {
	Task         *model.Task
	Info         *relaycommon.RelayInfo
	Target       int
	AfterPublish func()
}

func BindStudioTask(c *gin.Context, task *model.Task) *StudioBilling {
	b := &StudioBilling{Task: task, Target: task.Quota}
	SetDurableAsyncBilling(c)
	c.Set("image_studio_billing", b)
	return b
}

func StudioBillingFor(c *gin.Context) *StudioBilling {
	if c == nil {
		return nil
	}
	value, _ := c.Get("image_studio_billing")
	billing, _ := value.(*StudioBilling)
	return billing
}

func (b *StudioBilling) Bind(info *relaycommon.RelayInfo) {
	b.Info = info
	info.IsPlayground = true
	info.ForcePreConsume = true
	info.Billing = b
	info.RequestId = b.Task.PrivateData.RequestId
	info.BillingSource = b.Task.PrivateData.BillingSource
	info.SubscriptionId = b.Task.PrivateData.SubscriptionId
	if info.SubscriptionId > 0 {
		info.SubscriptionPreConsumed = int64(b.Task.Quota)
	}
	info.FinalPreConsumedQuota = b.Task.Quota
}

func (b *StudioBilling) ReserveBeforeSubmit(quota int) error { return b.Reserve(quota) }
func (b *StudioBilling) Reserve(quota int) error {
	if b.Info == nil || b.Task.UserId != b.Info.UserId || b.Task.Group != b.Info.UsingGroup {
		return errors.New("studio funding group changed")
	}
	if b.Task.StudioPhase != model.StudioPending {
		return errors.New("studio task already submitted")
	}
	if quota < 0 || quota > common.MaxQuota {
		return errors.New("invalid studio reservation")
	}
	if quota > b.Task.Quota {
		if b.Task.Quota == 0 && b.Task.PrivateData.BillingSource == "" {
			if err := model.FundUnpricedStudioTask(b.Task, quota, b.Info.UserSetting.BillingPreference); err != nil {
				return err
			}
		} else if err := model.SettleImageStudioPluginTask(b.Task, quota, b.Task.Data, false); err != nil {
			return err
		}
		b.Bind(b.Info)
	}
	return nil
}
func (b *StudioBilling) GetPreConsumedQuota() int { return b.Task.Quota }
func (b *StudioBilling) NeedsRefund() bool        { return false }
func (b *StudioBilling) Refund(*gin.Context)      {}
func (b *StudioBilling) Settle(quota int) error {
	if quota < 0 || quota > common.MaxQuota {
		return errors.New("invalid studio settlement")
	}
	b.Target = quota
	return nil
}

// Mark the external operation before the network call. If the process dies
// after this commit, a missing response does not authorize a second submit.
func BeginStudioSubmission(c *gin.Context, info *relaycommon.RelayInfo) error {
	b := StudioBillingFor(c)
	if b == nil {
		return nil
	}
	t := b.Task
	if info == nil || info.ChannelMeta == nil || t.StudioPhase != model.StudioPending || t.UserId != info.UserId || t.Group != info.UsingGroup {
		return errors.New("studio claim or group changed")
	}
	if err := ValidateBillingGroup(info); err != nil {
		return err
	}
	if info.TaskRelayInfo != nil {
		identity := model.InitTask(t.Platform, info)
		t.PrivateData.Key = identity.PrivateData.Key
		t.PrivateData.CredentialAccount = identity.PrivateData.CredentialAccount
	}
	t.ChannelId = info.ChannelId
	t.Properties.UpstreamModelName = info.UpstreamModelName
	t.Properties.OriginModelName = info.OriginModelName
	t.PrivateData.BillingContext = &model.TaskBillingContext{
		ModelPrice: info.PriceData.ModelPrice, GroupRatio: info.PriceData.GroupRatioInfo.GroupRatio, ModelRatio: info.PriceData.ModelRatio,
		OtherRatios: info.PriceData.OtherRatios(), OriginModelName: info.OriginModelName, PerCallBilling: info.PriceData.UsePrice, TieredSnapshot: info.TieredBillingSnapshot,
	}
	b.Info = info
	return model.AdvanceStudioTask(t, model.StudioSending)
}

func RejectStudioSubmission(c *gin.Context, status int) {
	if b := StudioBillingFor(c); b != nil && status >= 400 && status < 500 && status != http.StatusRequestTimeout && status != http.StatusConflict {
		if err := model.AdvanceStudioTask(b.Task, model.StudioRejected); err != nil {
			logger.LogError(c, err.Error())
		}
	}
}

// ValidateBillingGroup runs after routing, before price-based early returns.
func ValidateBillingGroup(info *relaycommon.RelayInfo) error {
	if info == nil || info.UserId <= 0 {
		return nil
	}
	switch info.BillingSource {
	case BillingSourceSubscription:
		return model.CheckSubscriptionFunding(info.UserId, info.SubscriptionId, info.RequestId, info.UsingGroup)
	case BillingSourceWallet:
		allowed, err := model.UserActiveSubscriptionsAllowWalletOverflow(info.UserId, info.UsingGroup)
		if err != nil {
			return err
		}
		if !allowed {
			return errors.New("subscription does not permit wallet billing for the selected group")
		}
	}
	return nil
}
