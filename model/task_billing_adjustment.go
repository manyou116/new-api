package model

import (
	"errors"
	"math"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const TaskBillingAdjustmentRefund = "refund"

// TaskBillingAdjustment is the primary-database idempotency ledger for task
// balance changes. The composite unique index is supported by SQLite, MySQL,
// and PostgreSQL and makes concurrent timeout/worker refunds single-winner.
type TaskBillingAdjustment struct {
	ID             int64  `json:"id" gorm:"primaryKey"`
	TaskID         string `json:"task_id" gorm:"type:varchar(191);uniqueIndex:idx_task_billing_adjustment,priority:1"`
	Kind           string `json:"kind" gorm:"type:varchar(32);uniqueIndex:idx_task_billing_adjustment,priority:2"`
	UserID         int    `json:"user_id" gorm:"index"`
	SubscriptionID int    `json:"subscription_id" gorm:"index"`
	Quota          int    `json:"quota"`
	CreatedAt      int64  `json:"created_at" gorm:"index"`
}

// ApplyTaskRefundTarget atomically moves the task's total refund to targetQuota.
// It supports both positive corrections and charge-backs when a late final
// settlement differs from an earlier timeout estimate.
func ApplyTaskRefundTarget(taskID string, userID int, subscriptionID int, targetQuota int) (int, error) {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" || userID <= 0 || targetQuota < 0 || targetQuota > common.MaxQuota {
		return 0, errors.New("invalid task refund")
	}
	appliedDelta := 0
	err := DB.Transaction(func(tx *gorm.DB) error {
		adjustment := &TaskBillingAdjustment{
			TaskID:         taskID,
			Kind:           TaskBillingAdjustmentRefund,
			UserID:         userID,
			SubscriptionID: subscriptionID,
			Quota:          0,
			CreatedAt:      time.Now().Unix(),
		}
		result := tx.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "task_id"}, {Name: "kind"}},
			DoNothing: true,
		}).Create(adjustment)
		if result.Error != nil {
			return result.Error
		}
		if err := lockForUpdate(tx).
			Where("task_id = ? AND kind = ?", taskID, TaskBillingAdjustmentRefund).
			First(adjustment).Error; err != nil {
			return err
		}
		if adjustment.UserID != userID || adjustment.SubscriptionID != subscriptionID {
			return errors.New("task refund billing identity mismatch")
		}
		appliedDelta = targetQuota - adjustment.Quota
		if appliedDelta == 0 {
			return nil
		}

		if adjustment.SubscriptionID > 0 {
			var receipt SubscriptionPreConsumeRecord
			lookup := lockForUpdate(tx).Where("task_id = ? AND user_id = ? AND user_subscription_id = ?", taskID, userID, subscriptionID).Limit(1).Find(&receipt)
			if lookup.Error != nil {
				return lookup.Error
			}
			var subscription UserSubscription
			if err := lockForUpdate(tx).Where("id = ? AND user_id = ?", adjustment.SubscriptionID, userID).First(&subscription).Error; err != nil {
				return err
			}
			if lookup.RowsAffected > 0 {
				if receipt.Status == "settled" || receipt.Applied == nil || int64(appliedDelta) > *receipt.Applied {
					return errors.New("refund exceeds funded studio quota")
				}
				*receipt.Applied -= int64(appliedDelta)
				if *receipt.Applied == 0 {
					receipt.Status = "refunded"
				} else {
					receipt.Status = "consumed"
				}
				if err := tx.Save(&receipt).Error; err != nil {
					return err
				}
				if receipt.QuotaPeriod != subscription.QuotaPeriod {
					appliedDelta = 0
					return tx.Model(adjustment).Update("quota", targetQuota).Error
				}
			} else if subscription.QuotaPeriod != 0 {
				return errors.New("missing subscription period evidence")
			}
			subscription.AmountUsed -= int64(appliedDelta)
			if subscription.AmountUsed < 0 {
				return errors.New("subscription refund exceeds funded usage")
			}
			if subscription.AmountTotal > 0 && subscription.AmountUsed > subscription.AmountTotal {
				return errors.New("subscription refund adjustment exceeds total")
			}
			if err := tx.Save(&subscription).Error; err != nil {
				return err
			}
		} else {
			query := tx.Model(&User{}).Where("id = ?", userID)
			if appliedDelta > 0 {
				query = query.Where("quota <= ?", common.MaxWalletQuota-appliedDelta)
			} else {
				query = query.Where("quota >= ?", -appliedDelta)
			}
			result = query.Update("quota", gorm.Expr("quota + ?", appliedDelta))
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected != 1 {
				return gorm.ErrRecordNotFound
			}
		}
		return tx.Model(adjustment).Updates(map[string]any{
			"quota":           targetQuota,
			"subscription_id": subscriptionID,
		}).Error
	})
	if err != nil {
		return 0, err
	}
	if appliedDelta != 0 && subscriptionID == 0 {
		syncReservedWalletQuota(userID, appliedDelta)
	}
	return appliedDelta, nil
}

func GetTimedOutImageStudioTasks(cutoffUnix int64, limit int) []*Task {
	if limit <= 0 {
		return nil
	}
	var tasks []*Task
	// Only IN_PROGRESS is recovered by timeout. QUEUED jobs are durable and
	// reclaimed by workers after restart instead of being force-failed.
	err := DB.Where("platform = ?", constant.TaskPlatformImageStudio).
		Where("status = ?", TaskStatusInProgress).
		Where("progress != ?", "100%").
		Where("studio_phase IN ?", []string{StudioPending, StudioPolling, StudioResult, StudioRejected}).
		Where("start_time > 0 AND start_time < ?", cutoffUnix).
		Order("submit_time").
		Limit(limit).
		Find(&tasks).Error
	if err != nil {
		return nil
	}
	return tasks
}

func GetUnrefundedFailedImageStudioTasks(limit int) []*Task {
	if limit <= 0 {
		return nil
	}
	var tasks []*Task
	matchingLedger := DB.Model(&TaskBillingAdjustment{}).
		Select("1").
		Where("task_billing_adjustments.task_id = tasks.task_id").
		Where("task_billing_adjustments.kind = ?", TaskBillingAdjustmentRefund).
		Where("task_billing_adjustments.quota = tasks.quota")
	anyLedger := DB.Model(&TaskBillingAdjustment{}).
		Select("1").
		Where("task_billing_adjustments.task_id = tasks.task_id").
		Where("task_billing_adjustments.kind = ?", TaskBillingAdjustmentRefund)
	err := DB.Model(&Task{}).
		Where("platform = ? AND status = ?", constant.TaskPlatformImageStudio, TaskStatusFailure).
		Where("quota > 0 OR EXISTS (?)", anyLedger).
		Where("NOT EXISTS (?)", matchingLedger).
		Order("updated_at").
		Limit(limit).
		Find(&tasks).Error
	if err != nil {
		return nil
	}
	return tasks
}

// GetTaskRefundQuota returns the durable refund target already applied for a task.
func GetTaskRefundQuota(taskID string) int {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return 0
	}
	var adjustment TaskBillingAdjustment
	err := DB.Where("task_id = ? AND kind = ?", taskID, TaskBillingAdjustmentRefund).First(&adjustment).Error
	if err != nil {
		return 0
	}
	if adjustment.Quota < 0 {
		return 0
	}
	return adjustment.Quota
}

// ImageStudioDisplayQuota is the user-visible charge for studio tasks.
// Failed tasks show net charge after durable refunds so a refunded failure is 0.
func ImageStudioDisplayQuota(task *Task) int {
	if task == nil {
		return 0
	}
	quota := task.Quota
	if quota < 0 {
		return 0
	}
	if task.Status == TaskStatusFailure {
		refunded := GetTaskRefundQuota(task.TaskID)
		if refunded >= quota {
			return 0
		}
		if refunded > 0 {
			return quota - refunded
		}
	}
	return quota
}

const TaskBillingAdjustmentSettlement = "settlement"

// SettleImageStudioPluginTask persists a pre-submit increase or an existing
// plugin's final checkpoint. Newly generated output settles at publication.
func SettleImageStudioPluginTask(task *Task, targetQuota int, checkpoint []byte, final bool) error {
	if task == nil || task.ID <= 0 || task.UserId <= 0 {
		return errors.New("invalid image studio task")
	}
	var stored Task
	err := DB.Transaction(func(tx *gorm.DB) error {
		if err := lockForUpdate(tx).Where("id = ? AND user_id = ? AND platform = ?", task.ID, task.UserId, constant.TaskPlatformImageStudio).First(&stored).Error; err != nil {
			return err
		}
		if stored.Status != TaskStatusInProgress || stored.StudioAttempt != task.StudioAttempt || stored.StudioPhase != task.StudioPhase || (stored.StudioAttempt != "" && (final || stored.StudioPhase != StudioPending)) {
			return errors.New("image studio claim expired")
		}
		if err := adjustStudioFundingTx(tx, &stored, targetQuota, final); err != nil {
			return err
		}
		if task.StudioAttempt != "" {
			// The plugin snapshot becomes durable with the sending intent.
			// Saving it during a top-up would confuse an unsent job with
			// an interrupted network call after a restart.
			return tx.Model(&stored).Select("Quota", "PrivateData").Updates(&stored).Error
		}
		stored.Properties = task.Properties
		stored.PrivateData.BillingContext = task.PrivateData.BillingContext
		stored.Data = append(stored.Data[:0:0], checkpoint...)
		stored.UpdatedAt = common.GetTimestamp()
		return tx.Model(&stored).Select("Quota", "Data", "Properties", "PrivateData", "UpdatedAt").Updates(&stored).Error
	})
	if err != nil {
		return err
	}
	if stored.PrivateData.BillingSource != "subscription" {
		syncReservedWalletQuota(stored.UserId, stored.Quota-task.Quota)
	}
	if task.StudioAttempt != "" {
		task.Quota, task.PrivateData = stored.Quota, stored.PrivateData
	} else {
		*task = stored
	}
	return nil
}

// The caller owns a row lock on the task. All balance changes are relative
// to its durable hold, never to the worker's last in-memory estimate.
func adjustStudioFundingTx(tx *gorm.DB, task *Task, target int, final bool) error {
	if target < 0 || target > common.MaxQuota || task.Quota < 0 || task.Quota > common.MaxQuota {
		return errors.New("invalid image studio settlement")
	}
	var rows []TaskBillingAdjustment
	if err := tx.Where("task_id = ? AND kind IN ?", task.TaskID, []string{TaskBillingAdjustmentSettlement, TaskBillingAdjustmentRefund}).Find(&rows).Error; err != nil {
		return err
	}
	for _, row := range rows {
		if row.Kind == TaskBillingAdjustmentRefund && row.Quota > 0 {
			return errors.New("image studio task was already refunded")
		}
		if row.Kind == TaskBillingAdjustmentSettlement {
			if !final || row.Quota != target || row.UserID != task.UserId {
				return errors.New("conflicting image studio settlement")
			}
			return nil
		}
	}
	delta := target - task.Quota
	subID := task.PrivateData.SubscriptionId
	if task.PrivateData.BillingSource == "subscription" {
		if subID <= 0 {
			return errors.New("missing image studio subscription")
		}
		if task.PrivateData.RequestId != "" {
			paid, err := setSubscriptionChargeTx(tx, task.PrivateData.RequestId, task.UserId, subID, task.Group, int64(target), !final)
			if err != nil {
				return err
			}
			task.Quota += int(paid)
		} else {
			var sub UserSubscription
			if err := lockForUpdate(tx).Where("id = ? AND user_id = ?", subID, task.UserId).First(&sub).Error; err != nil {
				return err
			}
			if sub.QuotaPeriod != 0 || (delta > 0 && (sub.Status != "active" || sub.EndTime <= common.GetTimestamp() || !IsSubscriptionGroupAllowed(sub.AllowedTokenGroups, task.Group))) {
				return errors.New("invalid legacy subscription hold")
			}
			if err := postConsumeUserSubscriptionDeltaTx(tx, subID, int64(delta)); err != nil {
				return err
			}
			task.Quota = target
		}
	} else {
		if subID != 0 || (task.PrivateData.BillingSource != "" && task.PrivateData.BillingSource != "wallet") {
			return errors.New("inconsistent studio funding source")
		}
		if task.StudioAttempt != "" && target > 0 && task.PrivateData.BillingSource == "" {
			return errors.New("no authorized funding source for studio charge")
		}
		if !final || delta > 0 {
			allowed, err := walletOverflowAllowedTx(tx, task.UserId, task.Group, common.GetTimestamp())
			if err != nil {
				return err
			}
			if !allowed && target > 0 {
				return errors.New("wallet billing is disabled for this subscription group")
			}
		}
		if delta > 0 {
			ok, err := reserveUserQuotaDB(tx, task.UserId, delta)
			if err != nil {
				return err
			}
			if !ok {
				return ErrInsufficientUserQuota
			}
		} else if delta < 0 {
			update := tx.Model(&User{}).Where("id = ? AND quota <= ?", task.UserId, common.MaxWalletQuota+delta).Update("quota", gorm.Expr("quota - ?", delta))
			if update.Error != nil {
				return update.Error
			}
			if update.RowsAffected != 1 {
				return ErrWalletQuotaLimitExceeded
			}
		}
		if target > 0 {
			task.PrivateData.BillingSource = "wallet"
		}
		task.Quota = target
	}
	task.PrivateData.StudioHeldQuota = task.Quota
	if !final {
		return nil
	}
	return tx.Create(&TaskBillingAdjustment{TaskID: task.TaskID, Kind: TaskBillingAdjustmentSettlement, UserID: task.UserId, SubscriptionID: subID, Quota: task.Quota, CreatedAt: common.GetTimestamp()}).Error
}

// AdjustTaskCharge updates the persisted quote, its funding and token together.
// Competing callbacks may only move the quote they actually observed. The
// token tracks the full price independently of a capped subscription debit.
func AdjustTaskCharge(task *Task, target int) (bool, error) {
	if task == nil || task.ID <= 0 || task.Platform == constant.TaskPlatformImageStudio || target < 0 || target > common.MaxQuota {
		return false, errors.New("invalid task charge")
	}
	var token Token
	var applied *int
	changed := false
	delta := target - task.Quota
	err := DB.Transaction(func(tx *gorm.DB) error {
		var stored Task
		if err := lockForUpdate(tx).Where("id = ? AND user_id = ? AND task_id = ?", task.ID, task.UserId, task.TaskID).First(&stored).Error; err != nil {
			return err
		}
		p := stored.PrivateData
		if stored.Platform == constant.TaskPlatformImageStudio || p.BillingSource != task.PrivateData.BillingSource || p.TokenId != task.PrivateData.TokenId || p.SubscriptionId != task.PrivateData.SubscriptionId || p.RequestId != task.PrivateData.RequestId {
			return errors.New("task funding identity changed")
		}
		if stored.Quota == target {
			return nil
		}
		if stored.Quota != task.Quota || stored.Quota < 0 || stored.Quota > common.MaxQuota {
			return errors.New("stale task charge")
		}
		updates := map[string]any{"quota": target}
		if p.BillingSource == "subscription" {
			if p.SubscriptionId <= 0 {
				return errors.New("missing subscription")
			}
			if p.RequestId != "" {
				if _, err := setSubscriptionChargeTx(tx, p.RequestId, stored.UserId, p.SubscriptionId, stored.Group, int64(target), false); err != nil {
					return err
				}
			} else {
				var sub UserSubscription
				if err := lockForUpdate(tx).Where("id = ? AND user_id = ?", p.SubscriptionId, stored.UserId).First(&sub).Error; err != nil {
					return err
				}
				if sub.QuotaPeriod != 0 {
					return errors.New("unknown legacy subscription period")
				}
				paid := stored.Quota
				if p.SubscriptionApplied != nil {
					paid = *p.SubscriptionApplied
				}
				if paid < 0 || paid > stored.Quota || sub.AmountUsed < 0 {
					return errors.New("invalid legacy subscription charge")
				}
				change := int64(min(target-paid, max(delta, 0)))
				if change > 0 && sub.AmountTotal > 0 {
					change = min(change, max(sub.AmountTotal-sub.AmountUsed, 0))
				}
				if change < -sub.AmountUsed || change > math.MaxInt64-sub.AmountUsed {
					return errors.New("invalid legacy subscription adjustment")
				}
				sub.AmountUsed += change
				if err := tx.Save(&sub).Error; err != nil {
					return err
				}
				applied = common.GetPointer(paid + int(change))
				p.SubscriptionApplied = applied
				updates["private_data"] = p
			}
		} else {
			q := tx.Model(&User{}).Where("id = ?", stored.UserId)
			if delta < 0 {
				q = q.Where("quota <= ?", common.MaxWalletQuota+delta)
			}
			res := q.Update("quota", gorm.Expr("quota - ?", delta))
			if res.Error != nil {
				return res.Error
			}
			if res.RowsAffected != 1 {
				return errors.New("cannot adjust task wallet")
			}
		}
		if p.TokenId > 0 {
			r := lockForUpdate(tx).Where("id = ? AND user_id = ?", p.TokenId, stored.UserId).Limit(1).Find(&token)
			if r.Error != nil {
				return r.Error
			}
			// A deleted token must not prevent a wallet refund.
			if r.RowsAffected == 1 {
				if err := tx.Model(&token).Updates(map[string]any{"remain_quota": gorm.Expr("remain_quota - ?", delta), "used_quota": gorm.Expr("used_quota + ?", delta), "accessed_time": common.GetTimestamp()}).Error; err != nil {
					return err
				}
			}
		}
		result := tx.Model(&stored).Where("quota = ?", stored.Quota).Updates(updates)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return errors.New("task charge changed concurrently")
		}
		changed = true
		return nil
	})
	if err != nil {
		return false, err
	}
	task.Quota = target
	if applied != nil {
		task.PrivateData.SubscriptionApplied = applied
	}
	if changed && common.RedisEnabled {
		if task.PrivateData.BillingSource != "subscription" {
			syncReservedWalletQuota(task.UserId, delta)
		}
		if token.Id > 0 {
			if _, err := cacheApplyTokenQuotaDelta(token.Id, token.Key, -int64(delta)); err != nil {
				common.SysError(common.LogText("failed to sync task token balance: %s", err.Error()))
			}
		}
	}
	return changed, nil
}
