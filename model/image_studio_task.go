package model

import (
	"errors"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"gorm.io/gorm"
)

// ClaimNextImageStudioTask atomically moves one durable QUEUED studio job to
// IN_PROGRESS. Empty queues use Find (not First) so idle polls stay quiet.
func ClaimNextImageStudioTask() (*Task, error) {
	var claimed *Task
	err := DB.Transaction(func(tx *gorm.DB) error {
		var tasks []Task
		// Keep the batch gate in a correlated EXISTS subquery instead of
		// joining it into the lock target. PostgreSQL rejects a bare FOR UPDATE
		// when the selected relation contains the nullable side of an outer join.
		releasedBatch := tx.Table("image_studio_batch_items AS studio_items").
			Select("1").
			Joins("JOIN image_studio_batches AS studio_batches ON studio_batches.id = studio_items.batch_db_id").
			Where("studio_items.task_db_id = tasks.id AND studio_batches.user_id = tasks.user_id AND studio_batches.status IN ?", []ImageStudioBatchStatus{ImageStudioBatchStatusQueued, ImageStudioBatchStatusRunning})
		if err := lockForUpdate(tx).
			Where("tasks.platform = ? AND tasks.status = ?", constant.TaskPlatformImageStudio, TaskStatusQueued).
			Where("EXISTS (?)", releasedBatch).
			Order("tasks.queue_priority DESC, tasks.submit_time, tasks.id").
			Limit(1).
			Find(&tasks).Error; err != nil {
			return err
		}
		if len(tasks) == 0 {
			return nil
		}
		task := tasks[0]
		now := time.Now().Unix()
		task.StudioAttempt = common.GetUUID()
		task.PrivateData.NodeName = common.NodeName
		if task.StudioPhase == "" {
			task.StudioPhase = StudioPending
		}
		result := tx.Model(&Task{}).
			Where("id = ? AND status = ?", task.ID, TaskStatusQueued).
			Updates(map[string]any{
				"status":         TaskStatusInProgress,
				"progress":       "10%",
				"studio_attempt": task.StudioAttempt,
				"studio_phase":   task.StudioPhase,
				"private_data":   task.PrivateData,
				"start_time":     now,
				"updated_at":     now,
			})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return nil
		}
		task.Status = TaskStatusInProgress
		task.Progress = "10%"
		task.StartTime = now
		task.UpdatedAt = now
		claimed = &task
		return nil
	})
	return claimed, err
}

// ListInProgressImageStudioTasks returns active studio jobs for orphan reclaim.
func ListInProgressImageStudioTasks(limit int) ([]*Task, error) {
	if limit <= 0 {
		limit = 100
	}
	var tasks []*Task
	err := DB.Where("platform = ? AND status = ? AND studio_phase IN ?", constant.TaskPlatformImageStudio, TaskStatusInProgress, []string{StudioPending, StudioPolling, StudioResult}).
		Order("start_time, id").
		Limit(limit).
		Find(&tasks).Error
	return tasks, err
}

// AdvanceStudioTask checks both the execution owner and the preceding phase.
// A lost worker cannot publish or resubmit an operation another worker owns.
func AdvanceStudioTask(task *Task, phase string) error {
	if task == nil || task.StudioAttempt == "" {
		return errors.New("studio task has no active claim")
	}
	switch task.StudioPhase {
	case StudioPending:
		if phase != StudioSending {
			return errors.New("studio task has not been submitted")
		}
	case StudioSending, StudioPolling:
		if phase != StudioPolling && phase != StudioResult && phase != StudioRejected {
			return errors.New("invalid studio submission transition")
		}
	default:
		return errors.New("studio task is no longer executing")
	}
	result := DB.Model(&Task{}).Where("id = ? AND user_id = ? AND platform = ? AND status = ? AND studio_attempt = ? AND studio_phase = ?", task.ID, task.UserId, constant.TaskPlatformImageStudio, TaskStatusInProgress, task.StudioAttempt, task.StudioPhase).Updates(map[string]any{
		"studio_phase": phase, "studio_target": task.StudioTarget, "data": task.Data, "private_data": task.PrivateData, "properties": task.Properties, "channel_id": task.ChannelId, "updated_at": common.GetTimestamp(),
	})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		// MySQL reports zero for an unchanged polling checkpoint.
		if task.StudioPhase == StudioPolling && phase == StudioPolling {
			var count int64
			err := DB.Model(&Task{}).Where("id = ? AND user_id = ? AND platform = ? AND status = ? AND studio_attempt = ? AND studio_phase = ?", task.ID, task.UserId, constant.TaskPlatformImageStudio, TaskStatusInProgress, task.StudioAttempt, phase).Count(&count).Error
			if err != nil {
				return err
			}
			if count == 1 {
				return nil
			}
		}
		return errors.New("studio task claim lost")
	}
	task.StudioPhase = phase
	return nil
}

func RequeueClaimedStudioTask(task *Task) (bool, error) {
	if task.StudioAttempt == "" || task.StudioPhase != StudioPending && task.StudioPhase != StudioPolling {
		return false, errors.New("studio task cannot be replayed")
	}
	result := DB.Model(&Task{}).Where("id = ? AND platform = ? AND status = ? AND studio_attempt = ? AND studio_phase = ?", task.ID, constant.TaskPlatformImageStudio, TaskStatusInProgress, task.StudioAttempt, task.StudioPhase).Updates(map[string]any{"status": TaskStatusQueued, "progress": "0%", "updated_at": common.GetTimestamp(), "start_time": 0, "studio_attempt": ""})
	return result.RowsAffected == 1, result.Error
}
