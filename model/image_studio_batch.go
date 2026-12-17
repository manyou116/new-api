package model

import (
	"errors"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type ImageStudioBatchStatus string

const (
	ImageStudioBatchStatusSubmitting     ImageStudioBatchStatus = "submitting"
	ImageStudioBatchStatusQueued         ImageStudioBatchStatus = "queued"
	ImageStudioBatchStatusRunning        ImageStudioBatchStatus = "running"
	ImageStudioBatchStatusCompleted      ImageStudioBatchStatus = "completed"
	ImageStudioBatchStatusPartialFailure ImageStudioBatchStatus = "partial_failure"
	ImageStudioBatchStatusFailed         ImageStudioBatchStatus = "failed"
)

// ImageStudioBatch is the user-visible durable unit for one Studio submission.
// One batch owns many one-image Task rows. The request body is stored once and
// shared read-only by all child tasks so large edit batches do not duplicate
// multipart reference images hundreds of times.
type ImageStudioBatch struct {
	ID          int64                  `json:"-" gorm:"primaryKey"`
	BatchID     string                 `json:"batch_id" gorm:"type:varchar(128);uniqueIndex;not null"`
	UserID      int                    `json:"-" gorm:"index;not null"`
	Mode        string                 `json:"mode" gorm:"type:varchar(20);not null"`
	Group       string                 `json:"group" gorm:"type:varchar(50);not null"`
	Model       string                 `json:"model" gorm:"type:varchar(191);not null"`
	Prompt      string                 `json:"prompt" gorm:"type:text"`
	Size        string                 `json:"size" gorm:"type:varchar(64)"`
	Quality     string                 `json:"quality" gorm:"type:varchar(64)"`
	TotalCount  int                    `json:"total_count" gorm:"not null"`
	Priority    int                    `json:"-" gorm:"index;not null"`
	Status      ImageStudioBatchStatus `json:"status" gorm:"type:varchar(24);index;not null"`
	BodyKey     string                 `json:"-" gorm:"type:varchar(512);not null"`
	ContentType string                 `json:"-" gorm:"type:varchar(255)"`
	RelayPath   string                 `json:"-" gorm:"type:varchar(255);not null"`
	CreatedAt   int64                  `json:"created_at" gorm:"index;not null"`
	UpdatedAt   int64                  `json:"updated_at" gorm:"not null"`
}

// ImageStudioBatchItem gives batch membership a relational identity instead of
// hiding it only inside Task.Data JSON. TaskDBID is unique: one generated image
// can belong to exactly one Studio batch.
type ImageStudioBatchItem struct {
	ID         int64 `json:"-" gorm:"primaryKey"`
	BatchDBID  int64 `json:"-" gorm:"uniqueIndex:idx_image_studio_batch_index,priority:1;index;not null"`
	TaskDBID   int64 `json:"-" gorm:"uniqueIndex;not null"`
	BatchIndex int   `json:"batch_index" gorm:"uniqueIndex:idx_image_studio_batch_index,priority:2;not null"`
}

type ImageStudioLibrarySummary struct {
	TotalCount    int `json:"total_count"`
	QueuedCount   int `json:"queued_count"`
	ActiveCount   int `json:"active_count"`
	SuccessCount  int `json:"success_count"`
	FailureCount  int `json:"failure_count"`
	FinishedCount int `json:"finished_count"`
}

type ImageStudioBatchSummary struct {
	BatchID       string                 `json:"batch_id"`
	Mode          string                 `json:"mode"`
	Group         string                 `json:"group"`
	Model         string                 `json:"model"`
	Prompt        string                 `json:"prompt"`
	Size          string                 `json:"size"`
	Quality       string                 `json:"quality"`
	TotalCount    int                    `json:"total_count"`
	QueuedCount   int                    `json:"queued_count"`
	ActiveCount   int                    `json:"active_count"`
	SuccessCount  int                    `json:"success_count"`
	FailureCount  int                    `json:"failure_count"`
	DeletedCount  int                    `json:"deleted_count"`
	FinishedCount int                    `json:"finished_count"`
	Progress      int                    `json:"progress"`
	Status        ImageStudioBatchStatus `json:"status"`
	CreatedAt     int64                  `json:"created_at"`
	UpdatedAt     int64                  `json:"updated_at"`
}

// EnqueueImageStudioBatch commits every child, its funding and the ordered
// membership together. A worker cannot observe a partial submission.
func EnqueueImageStudioBatch(batch *ImageStudioBatch, tasks []*Task, quota int, preference string) error {
	if batch == nil || batch.UserID <= 0 || batch.BodyKey == "" || len(tasks) == 0 || len(tasks) != batch.TotalCount || len(tasks) > constant.ImageStudioMaxBatchSize || quota < 0 || quota > common.MaxQuota {
		return errors.New("invalid image studio submission")
	}
	now := GetDBTimestamp()
	batch.CreatedAt, batch.UpdatedAt = now, now
	batch.Status = ImageStudioBatchStatusQueued
	pref := common.NormalizeBillingPreference(preference)
	walletTotal := 0
	err := DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(batch).Error; err != nil {
			return err
		}
		for index, task := range tasks {
			if task == nil || task.UserId != batch.UserID || task.Group != batch.Group || task.PrivateData.StudioBodyKey != batch.BodyKey || task.Platform != constant.TaskPlatformImageStudio || task.Status != TaskStatusQueued || task.PrivateData.RequestId == "" {
				return errors.New("invalid studio batch member")
			}
			task.StudioPhase = StudioPending
			if quota > 0 {
				if err := reserveStudioTaskTx(tx, task, quota, pref, now); err != nil {
					return err
				}
				if task.PrivateData.BillingSource == "wallet" {
					walletTotal += quota
				}
			}
			if err := tx.Create(task).Error; err != nil {
				return err
			}
			if err := tx.Create(&ImageStudioBatchItem{BatchDBID: batch.ID, TaskDBID: task.ID, BatchIndex: index + 1}).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err == nil {
		syncReservedWalletQuota(batch.UserID, walletTotal)
	}
	return err
}

// A failed database operation aborts the whole batch. Only an exhausted
// eligible source permits trying the other source.
func reserveStudioTaskTx(tx *gorm.DB, task *Task, quota int, pref string, now int64) error {
	sources := []string{"subscription", "wallet"}
	switch pref {
	case "wallet_only":
		sources = []string{"wallet"}
	case "subscription_only":
		sources = []string{"subscription"}
	case "wallet_first":
		sources = []string{"wallet", "subscription"}
	}
	for _, source := range sources {
		switch source {
		case "subscription":
			var receipt SubscriptionPreConsumeResult
			err := preConsumeSubscriptionTx(tx, task.PrivateData.RequestId, task.UserId, task.Group, int64(quota), now, &receipt)
			if errors.Is(err, ErrNoActiveSubscription) || errors.Is(err, ErrSubscriptionInsufficient) {
				continue
			}
			if err != nil {
				return err
			}
			task.PrivateData.SubscriptionId = receipt.UserSubscriptionId
			result := tx.Model(&SubscriptionPreConsumeRecord{}).Where("request_id = ? AND (task_id IS NULL OR task_id = ?)", task.PrivateData.RequestId, "").Update("task_id", task.TaskID)
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected != 1 {
				return errors.New("studio reservation already belongs to another task")
			}
		case "wallet":
			allowed, err := walletOverflowAllowedTx(tx, task.UserId, task.Group, now)
			if err != nil {
				return err
			}
			if !allowed {
				continue
			}
			ok, err := reserveUserQuotaDB(tx, task.UserId, quota)
			if err != nil {
				return err
			}
			if !ok {
				continue
			}
		}
		task.PrivateData.BillingSource = source
		task.PrivateData.StudioHeldQuota = quota
		task.Quota = quota
		return nil
	}
	return ErrInsufficientUserQuota
}

func CreateImageStudioBatch(batch *ImageStudioBatch) error {
	if batch == nil || batch.UserID <= 0 || strings.TrimSpace(batch.BatchID) == "" || batch.TotalCount <= 0 {
		return errors.New("invalid image studio batch")
	}
	now := time.Now().Unix()
	if batch.CreatedAt == 0 {
		batch.CreatedAt = now
	}
	batch.UpdatedAt = now
	if batch.Status == "" {
		batch.Status = ImageStudioBatchStatusQueued
	}
	return DB.Create(batch).Error
}

// RecoverSubmittingStudioBatch is only needed for pre-upgrade submissions.
// Resolve the gate and any partial children together, before refunding.
func RecoverSubmittingStudioBatch(batchID int64, reason string) (bool, []*Task, error) {
	var failed []*Task
	activated := false
	err := DB.Transaction(func(tx *gorm.DB) error {
		var batch ImageStudioBatch
		if err := lockForUpdate(tx).Where("id = ? AND status = ?", batchID, ImageStudioBatchStatusSubmitting).First(&batch).Error; err != nil {
			return err
		}
		var items []ImageStudioBatchItem
		if err := tx.Where("batch_db_id = ?", batchID).Order("batch_index").Find(&items).Error; err != nil {
			return err
		}
		complete := len(items) > 0 && len(items) == batch.TotalCount
		for index, item := range items {
			var task Task
			res := lockForUpdate(tx).Where("id = ? AND user_id = ? AND platform = ?", item.TaskDBID, batch.UserID, constant.TaskPlatformImageStudio).Limit(1).Find(&task)
			if res.Error != nil {
				return res.Error
			}
			if res.RowsAffected != 1 || task.Status != TaskStatusQueued {
				complete = false
				continue
			}
			if item.BatchIndex != index+1 || task.PrivateData.StudioBodyKey != batch.BodyKey || task.Group != batch.Group {
				complete = false
			}
			failed = append(failed, &task)
		}
		now := common.GetTimestamp()
		next := ImageStudioBatchStatusFailed
		if complete {
			next = ImageStudioBatchStatusQueued
		}
		change := tx.Model(&batch).Where("status = ?", ImageStudioBatchStatusSubmitting).Updates(map[string]any{"status": next, "updated_at": now})
		if change.Error != nil {
			return change.Error
		}
		if change.RowsAffected != 1 {
			return errors.New("studio batch was already resolved")
		}
		if complete {
			activated = true
			failed = nil
			return nil
		}
		for _, task := range failed {
			task.Status = TaskStatusFailure
			task.FailReason = reason
			task.Progress = "100%"
			task.FinishTime = now
			task.UpdatedAt = now
			r := tx.Model(task).Where("status = ?", TaskStatusQueued).Select("status", "progress", "fail_reason", "finish_time", "updated_at").Updates(task)
			if r.Error != nil {
				return r.Error
			}
			if r.RowsAffected != 1 {
				return errors.New("studio child changed during recovery")
			}
		}
		return nil
	})
	if err != nil {
		return false, nil, err
	}
	return activated, failed, nil
}

func ListStaleSubmittingImageStudioBatches(cutoff int64, limit int) ([]*ImageStudioBatch, error) {
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	var batches []*ImageStudioBatch
	err := DB.Where("status = ? AND created_at < ?", ImageStudioBatchStatusSubmitting, cutoff).
		Order("created_at, id").
		Limit(limit).
		Find(&batches).Error
	return batches, err
}

func CreateImageStudioBatchItem(item *ImageStudioBatchItem) error {
	if item == nil || item.BatchDBID <= 0 || item.TaskDBID <= 0 || item.BatchIndex <= 0 {
		return errors.New("invalid image studio batch item")
	}
	return DB.Create(item).Error
}

func EnsureImageStudioBatchItem(item *ImageStudioBatchItem) error {
	if item == nil || item.BatchDBID <= 0 || item.TaskDBID <= 0 || item.BatchIndex <= 0 {
		return errors.New("invalid image studio batch item")
	}
	return DB.Clauses(clause.OnConflict{DoNothing: true}).Create(item).Error
}

func ListUserImageStudioTasksWithoutBatch(userID int, afterID int64, limit int) ([]*Task, error) {
	if userID <= 0 {
		return nil, nil
	}
	if limit <= 0 || limit > 1000 {
		limit = 500
	}
	var tasks []*Task
	err := DB.Table("tasks").Select("tasks.*").
		Joins("LEFT JOIN image_studio_batch_items AS items ON items.task_db_id = tasks.id").
		Where("tasks.user_id = ? AND tasks.platform = ? AND tasks.id > ? AND items.id IS NULL", userID, constant.TaskPlatformImageStudio, afterID).
		Order("tasks.id ASC").Limit(limit).Find(&tasks).Error
	return tasks, err
}

func ExpandImageStudioBatchTotal(batchID int64, totalCount int) error {
	if batchID <= 0 || totalCount <= 0 {
		return nil
	}
	return DB.Model(&ImageStudioBatch{}).
		Where("id = ? AND total_count < ?", batchID, totalCount).
		Updates(map[string]any{"total_count": totalCount, "updated_at": time.Now().Unix()}).Error
}

func GetImageStudioBatch(userID int, batchID string) (*ImageStudioBatch, bool, error) {
	if userID <= 0 || strings.TrimSpace(batchID) == "" {
		return nil, false, nil
	}
	var batch ImageStudioBatch
	err := DB.Where("user_id = ? AND batch_id = ?", userID, strings.TrimSpace(batchID)).First(&batch).Error
	exists, err := RecordExist(err)
	if err != nil || !exists {
		return nil, exists, err
	}
	return &batch, true, nil
}

func GetImageStudioBatchByID(id int64) (*ImageStudioBatch, bool, error) {
	if id <= 0 {
		return nil, false, nil
	}
	var batch ImageStudioBatch
	err := DB.Where("id = ?", id).First(&batch).Error
	exists, err := RecordExist(err)
	if err != nil || !exists {
		return nil, exists, err
	}
	return &batch, true, nil
}

func GetUserImageStudioLibrarySummary(userID int) (*ImageStudioLibrarySummary, error) {
	summary := &ImageStudioLibrarySummary{}
	if userID <= 0 {
		return summary, nil
	}
	type statusCount struct {
		Status TaskStatus
		Count  int
	}
	var counts []statusCount
	if err := DB.Model(&Task{}).
		Select("status, COUNT(*) AS count").
		Where("user_id = ? AND platform = ?", userID, constant.TaskPlatformImageStudio).
		Group("status").Scan(&counts).Error; err != nil {
		return nil, err
	}
	for _, item := range counts {
		summary.TotalCount += item.Count
		switch item.Status {
		case TaskStatusQueued, TaskStatusNotStart, TaskStatusSubmitted:
			summary.QueuedCount += item.Count
		case TaskStatusInProgress:
			summary.ActiveCount += item.Count
		case TaskStatusSuccess:
			summary.SuccessCount += item.Count
		case TaskStatusFailure:
			summary.FailureCount += item.Count
		default:
			summary.ActiveCount += item.Count
		}
	}
	summary.FinishedCount = summary.SuccessCount + summary.FailureCount
	return summary, nil
}

func applyImageStudioTaskFilter(query *gorm.DB, filter string) *gorm.DB {
	switch strings.TrimSpace(filter) {
	case "active":
		return query.Where("status NOT IN ?", []TaskStatus{TaskStatusSuccess, TaskStatusFailure})
	case "completed":
		return query.Where("status = ?", TaskStatusSuccess)
	case "failed":
		return query.Where("status = ?", TaskStatusFailure)
	default:
		return query
	}
}

func ListUserImageStudioLibraryTasks(userID int, filter string, offset, limit int) ([]*Task, int64, error) {
	if userID <= 0 {
		return nil, 0, nil
	}
	if offset < 0 {
		offset = 0
	}
	if limit <= 0 || limit > 100 {
		limit = 60
	}
	base := DB.Model(&Task{}).Where("user_id = ? AND platform = ?", userID, constant.TaskPlatformImageStudio)
	base = applyImageStudioTaskFilter(base, filter)
	var total int64
	if err := base.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	var tasks []*Task
	query := DB.Where("user_id = ? AND platform = ?", userID, constant.TaskPlatformImageStudio)
	query = applyImageStudioTaskFilter(query, filter)
	if err := query.Omit("channel_id").Order("id DESC").Limit(limit).Offset(offset).Find(&tasks).Error; err != nil {
		return nil, 0, err
	}
	return tasks, total, nil
}

func ListUserImageStudioTasksByStatusBeforeID(userID int, status TaskStatus, beforeID int64, limit int) ([]*Task, error) {
	if userID <= 0 {
		return nil, nil
	}
	if limit <= 0 || limit > 500 {
		limit = 200
	}
	query := DB.Where("user_id = ? AND platform = ? AND status = ?", userID, constant.TaskPlatformImageStudio, status)
	if beforeID > 0 {
		query = query.Where("id < ?", beforeID)
	}
	var tasks []*Task
	err := query.Order("id DESC").Limit(limit).Find(&tasks).Error
	return tasks, err
}

func ListAllUserImageStudioBatches(userID int) ([]*ImageStudioBatch, error) {
	if userID <= 0 {
		return nil, nil
	}
	var batches []*ImageStudioBatch
	err := DB.Where("user_id = ?", userID).Order("id ASC").Find(&batches).Error
	return batches, err
}

func ListEmptyImageStudioBatchesByIDs(userID int, batchIDs []int64) ([]*ImageStudioBatch, error) {
	if userID <= 0 || len(batchIDs) == 0 {
		return nil, nil
	}
	var batches []*ImageStudioBatch
	err := DB.Table("image_studio_batches AS batches").
		Select("batches.*").
		Joins("LEFT JOIN image_studio_batch_items AS items ON items.batch_db_id = batches.id").
		Where("batches.user_id = ? AND batches.id IN ?", userID, batchIDs).
		Group("batches.id").
		Having("COUNT(items.id) = 0").
		Order("batches.id ASC").
		Find(&batches).Error
	return batches, err
}

func ListImageStudioBatchIDsForTasks(taskDBIDs []int64) ([]int64, error) {
	if len(taskDBIDs) == 0 {
		return nil, nil
	}
	var batchIDs []int64
	err := DB.Model(&ImageStudioBatchItem{}).
		Where("task_db_id IN ?", taskDBIDs).
		Distinct("batch_db_id").
		Pluck("batch_db_id", &batchIDs).Error
	return batchIDs, err
}

func ListUserImageStudioBatches(userID, offset, limit int) ([]*ImageStudioBatchSummary, int64, error) {
	if userID <= 0 {
		return nil, 0, nil
	}
	if offset < 0 {
		offset = 0
	}
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	var total int64
	if err := DB.Model(&ImageStudioBatch{}).Where("user_id = ?", userID).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	var batches []*ImageStudioBatch
	if err := DB.Where("user_id = ?", userID).Order("id DESC").Limit(limit).Offset(offset).Find(&batches).Error; err != nil {
		return nil, 0, err
	}
	summaries := make([]*ImageStudioBatchSummary, 0, len(batches))
	for _, batch := range batches {
		summary, err := imageStudioBatchSummary(batch)
		if err != nil {
			return nil, 0, err
		}
		summaries = append(summaries, summary)
	}
	return summaries, total, nil
}

func GetImageStudioBatchSummary(userID int, batchID string) (*ImageStudioBatchSummary, bool, error) {
	batch, exists, err := GetImageStudioBatch(userID, batchID)
	if err != nil || !exists {
		return nil, exists, err
	}
	summary, err := imageStudioBatchSummary(batch)
	return summary, err == nil, err
}

func imageStudioBatchSummary(batch *ImageStudioBatch) (*ImageStudioBatchSummary, error) {
	if batch == nil || batch.ID <= 0 {
		return nil, errors.New("invalid image studio batch")
	}
	type statusCount struct {
		Status TaskStatus
		Count  int
	}
	var counts []statusCount
	if err := DB.Table("image_studio_batch_items AS items").
		Select("tasks.status AS status, COUNT(*) AS count").
		Joins("JOIN tasks ON tasks.id = items.task_db_id").
		Where("items.batch_db_id = ?", batch.ID).
		Group("tasks.status").
		Scan(&counts).Error; err != nil {
		return nil, err
	}
	summary := &ImageStudioBatchSummary{
		BatchID: batch.BatchID, Mode: batch.Mode, Group: batch.Group, Model: batch.Model,
		Prompt: batch.Prompt, Size: batch.Size, Quality: batch.Quality, TotalCount: batch.TotalCount,
		Status: batch.Status, CreatedAt: batch.CreatedAt, UpdatedAt: batch.UpdatedAt,
	}
	for _, item := range counts {
		switch item.Status {
		case TaskStatusQueued, TaskStatusNotStart, TaskStatusSubmitted:
			summary.QueuedCount += item.Count
		case TaskStatusInProgress:
			summary.ActiveCount += item.Count
		case TaskStatusSuccess:
			summary.SuccessCount += item.Count
		case TaskStatusFailure:
			summary.FailureCount += item.Count
		default:
			summary.ActiveCount += item.Count
		}
	}
	joinedCount := summary.QueuedCount + summary.ActiveCount + summary.SuccessCount + summary.FailureCount
	if batch.Status != ImageStudioBatchStatusSubmitting && joinedCount < summary.TotalCount {
		// User cleanup removes terminal child rows but the batch keeps its original
		// requested size. Track those rows separately so clearing failed tasks makes
		// failure_count drop to zero without making durable progress regress. During
		// submit, missing children are not deletions: they simply are not inserted yet.
		summary.DeletedCount = summary.TotalCount - joinedCount
	}
	summary.FinishedCount = summary.SuccessCount + summary.FailureCount + summary.DeletedCount
	if summary.TotalCount > 0 {
		summary.Progress = summary.FinishedCount * 100 / summary.TotalCount
		if summary.Progress > 100 {
			summary.Progress = 100
		}
	}
	if batch.Status == ImageStudioBatchStatusSubmitting {
		summary.Status = ImageStudioBatchStatusQueued
		return summary, nil
	}
	summary.Status = deriveImageStudioBatchStatus(summary)
	if summary.DeletedCount > 0 && (batch.Status == ImageStudioBatchStatusCompleted || batch.Status == ImageStudioBatchStatusFailed || batch.Status == ImageStudioBatchStatusPartialFailure) {
		// Cleanup should not rewrite a terminal batch's historical generation
		// outcome. Deleted rows may have been either successes or failures.
		summary.Status = batch.Status
	}
	return summary, nil
}

func deriveImageStudioBatchStatus(summary *ImageStudioBatchSummary) ImageStudioBatchStatus {
	if summary == nil {
		return ImageStudioBatchStatusQueued
	}
	if summary.FinishedCount >= summary.TotalCount && summary.TotalCount > 0 {
		switch {
		case summary.SuccessCount == summary.TotalCount:
			return ImageStudioBatchStatusCompleted
		case summary.FailureCount == summary.TotalCount:
			return ImageStudioBatchStatusFailed
		default:
			return ImageStudioBatchStatusPartialFailure
		}
	}
	if summary.ActiveCount > 0 || summary.FinishedCount > 0 {
		return ImageStudioBatchStatusRunning
	}
	return ImageStudioBatchStatusQueued
}

func RefreshImageStudioBatch(batchDBID int64) (*ImageStudioBatchSummary, error) {
	batch, exists, err := GetImageStudioBatchByID(batchDBID)
	if err != nil || !exists {
		return nil, err
	}
	summary, err := imageStudioBatchSummary(batch)
	if err != nil {
		return nil, err
	}
	if batch.Status == ImageStudioBatchStatusSubmitting {
		// Public summaries intentionally expose an in-flight submit as queued, but
		// only complete batches may open the worker claim gate.
		return summary, nil
	}
	if summary.Status != batch.Status {
		now := time.Now().Unix()
		if err := DB.Model(&ImageStudioBatch{}).Where("id = ?", batch.ID).
			Updates(map[string]any{"status": summary.Status, "updated_at": now}).Error; err != nil {
			return nil, err
		}
		summary.UpdatedAt = now
	}
	return summary, nil
}

func GetImageStudioBatchForTask(taskDBID int64) (*ImageStudioBatch, bool, error) {
	if taskDBID <= 0 {
		return nil, false, nil
	}
	var batch ImageStudioBatch
	err := DB.Table("image_studio_batches AS batches").
		Select("batches.*").
		Joins("JOIN image_studio_batch_items AS items ON items.batch_db_id = batches.id").
		Where("items.task_db_id = ?", taskDBID).
		First(&batch).Error
	exists, err := RecordExist(err)
	if err != nil || !exists {
		return nil, exists, err
	}
	return &batch, true, nil
}

func ListImageStudioBatchTasks(userID int, batchID, filter string, offset, limit int) ([]*Task, int64, error) {
	batch, exists, err := GetImageStudioBatch(userID, batchID)
	if err != nil || !exists {
		return nil, 0, err
	}
	if offset < 0 {
		offset = 0
	}
	if limit <= 0 || limit > 100 {
		limit = 60
	}
	var total int64
	base := DB.Table("tasks").
		Joins("JOIN image_studio_batch_items AS items ON items.task_db_id = tasks.id").
		Where("items.batch_db_id = ?", batch.ID)
	base = applyImageStudioTaskFilter(base, filter)
	if err := base.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	var tasks []*Task
	query := DB.Table("tasks").
		Select("tasks.*").
		Joins("JOIN image_studio_batch_items AS items ON items.task_db_id = tasks.id").
		Where("items.batch_db_id = ?", batch.ID)
	query = applyImageStudioTaskFilter(query, filter)
	if err := query.Order("items.batch_index ASC").Limit(limit).Offset(offset).Find(&tasks).Error; err != nil {
		return nil, 0, err
	}
	return tasks, total, nil
}

func ListImageStudioBatchTasksAll(userID int, batchID string) ([]*Task, error) {
	batch, exists, err := GetImageStudioBatch(userID, batchID)
	if err != nil || !exists {
		return nil, err
	}
	var tasks []*Task
	err = DB.Table("tasks").Select("tasks.*").
		Joins("JOIN image_studio_batch_items AS items ON items.task_db_id = tasks.id").
		Where("items.batch_db_id = ?", batch.ID).
		Order("items.batch_index ASC").Find(&tasks).Error
	return tasks, err
}

func ListImageStudioBatchTasksByStatus(userID int, batchID string, status TaskStatus, limit int) ([]*Task, error) {
	batch, exists, err := GetImageStudioBatch(userID, batchID)
	if err != nil || !exists {
		return nil, err
	}
	if limit <= 0 || limit > 500 {
		limit = 200
	}
	var tasks []*Task
	err = DB.Table("tasks").Select("tasks.*").
		Joins("JOIN image_studio_batch_items AS items ON items.task_db_id = tasks.id").
		Where("items.batch_db_id = ? AND tasks.status = ?", batch.ID, status).
		Order("items.batch_index ASC").Limit(limit).Find(&tasks).Error
	return tasks, err
}

func ImageStudioBatchBodyKeyInUse(bodyKey string) (bool, error) {
	bodyKey = strings.TrimSpace(bodyKey)
	if bodyKey == "" {
		return false, nil
	}
	var count int64
	err := DB.Table("image_studio_batches AS batches").
		Joins("LEFT JOIN image_studio_batch_items AS items ON items.batch_db_id = batches.id").
		Joins("LEFT JOIN tasks ON tasks.id = items.task_db_id").
		Where("batches.body_key = ?", bodyKey).
		Where("batches.status = ? OR tasks.status NOT IN ?", ImageStudioBatchStatusSubmitting, []TaskStatus{TaskStatusSuccess, TaskStatusFailure}).
		Distinct("batches.id").
		Count(&count).Error
	return count > 0, err
}

func DeleteImageStudioBatch(batchDBID int64) error {
	if batchDBID <= 0 {
		return nil
	}
	return DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("batch_db_id = ?", batchDBID).Delete(&ImageStudioBatchItem{}).Error; err != nil {
			return err
		}
		return tx.Delete(&ImageStudioBatch{}, batchDBID).Error
	})
}

// A formerly free channel may become paid between queueing and execution.
func FundUnpricedStudioTask(task *Task, quota int, preference string) error {
	now := GetDBTimestamp()
	var stored Task
	err := DB.Transaction(func(tx *gorm.DB) error {
		if err := lockForUpdate(tx).Where("id = ? AND user_id = ? AND platform = ? AND status = ? AND studio_attempt = ? AND studio_phase = ? AND quota = 0", task.ID, task.UserId, constant.TaskPlatformImageStudio, TaskStatusInProgress, task.StudioAttempt, StudioPending).First(&stored).Error; err != nil {
			return err
		}
		if err := reserveStudioTaskTx(tx, &stored, quota, common.NormalizeBillingPreference(preference), now); err != nil {
			return err
		}
		return tx.Model(&stored).Select("Quota", "PrivateData").Updates(&stored).Error
	})
	if err != nil {
		return err
	}
	if stored.PrivateData.BillingSource == "wallet" {
		syncReservedWalletQuota(task.UserId, quota)
	}
	task.Quota, task.PrivateData = stored.Quota, stored.PrivateData
	return nil
}
