package controller

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"runtime/debug"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	taskdto "github.com/QuantumNous/new-api/dto"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relay"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
	"github.com/QuantumNous/new-api/relay/helper"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
)

const (
	imageStudioTaskPlatform = constant.TaskPlatformImageStudio
	imageStudioMaxTaskCount = constant.ImageStudioMaxBatchSize
)

type imageStudioTaskPayload struct {
	Request  imageStudioRequestMeta     `json:"request,omitempty"`
	Response any                        `json:"response,omitempty"`
	Usage    *dto.Usage                 `json:"usage,omitempty"`
	Plugin   *imageStudioPluginSnapshot `json:"plugin,omitempty"`
}

type imageStudioRequestMeta struct {
	imageStudioAnimation
	Model      string `json:"model,omitempty"`
	Prompt     string `json:"prompt,omitempty"`
	Size       string `json:"size,omitempty"`
	Quality    string `json:"quality,omitempty"`
	N          uint   `json:"n,omitempty"`
	Mode       string `json:"mode,omitempty"`
	Group      string `json:"group,omitempty"`
	RequestID  string `json:"request_id,omitempty"`
	BatchID    string `json:"batch_id,omitempty"`
	BatchIndex int    `json:"batch_index,omitempty"`
	BatchSize  int    `json:"batch_size,omitempty"`
}

type imageStudioEstimateResponse struct {
	EstimatedQuota int    `json:"estimated_quota"`
	PerImageQuota  int    `json:"per_image_quota"`
	Count          int    `json:"count"`
	ResolvedGroup  string `json:"resolved_group"`
}

func estimateImageStudioBatchQuota(perImageQuota int, count uint) int {
	return common.QuotaFromFloat(float64(perImageQuota) * float64(count))
}

// estimateImageStudioPerImageQuota follows the same pricing path as execute-time
// pre-consume, forced to n=1 so batch hold matches per-child billing.
func estimateImageStudioPerImageQuota(c *gin.Context, imageRequest *dto.ImageRequest) (quota int, usingGroup string, err error) {
	if imageRequest == nil {
		return 0, "", fmt.Errorf("invalid image request")
	}
	if quota, group, claimed, pluginErr := estimateImageStudioPluginQuota(c, imageRequest); claimed || pluginErr != nil {
		return quota, group, pluginErr
	}
	one := uint(1)
	imageRequest.N = &one
	relayInfo, err := relaycommon.GenRelayInfo(c, types.RelayFormatOpenAIImage, imageRequest, nil)
	if err != nil {
		return 0, "", err
	}
	relayInfo.InitChannelMeta(c)
	billingInput, err := helper.BuildBillingExprRequestInputFromRequest(imageRequest, relayInfo.RequestHeaders)
	if err != nil {
		return 0, "", err
	}
	relayInfo.BillingRequestInput = &billingInput
	meta := imageRequest.GetTokenCountMeta()
	tokens, err := service.EstimateRequestToken(c, meta, relayInfo)
	if err != nil {
		return 0, "", err
	}
	relayInfo.SetEstimatePromptTokens(tokens)
	priceData, err := helper.ModelPriceHelper(c, relayInfo, tokens, meta)
	if err != nil {
		return 0, "", err
	}
	if priceData.QuotaToPreConsume < 0 || relayInfo.QuotaClamp != nil {
		return 0, relayInfo.UsingGroup, errors.New("invalid image studio estimate")
	}
	return priceData.QuotaToPreConsume, relayInfo.UsingGroup, nil
}

// EstimateImageStudioCost follows the same pricing path used immediately
// before relay pre-consumption, but does not reserve quota or create a task.
// Studio batches execute as n=1 child requests, so the per-image rounded quota
// is multiplied by the requested batch count to match the real billing shape.
func EstimateImageStudioCost(c *gin.Context) {
	if !common.DrawingEnabled {
		c.JSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "image generation is disabled", "type": "invalid_request_error"}})
		return
	}
	if rejectImageStudioIfShuttingDown(c) {
		return
	}

	request, err := helper.GetAndValidateRequest(c, types.RelayFormatOpenAIImage)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	imageRequest, ok := request.(*dto.ImageRequest)
	if !ok {
		common.ApiErrorMsg(c, "invalid image request")
		return
	}

	if _, err := parseStudioAnimation(c, imageRequest); err != nil {
		common.ApiError(c, err)
		return
	}
	bodyStorage, err := common.GetBodyStorage(c)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	body, err := bodyStorage.Bytes()
	if err != nil {
		common.ApiError(c, err)
		return
	}
	count, err := imageStudioRequestedCount(c, c.Request.Header.Get("Content-Type"), body, imageRequest.N)
	if err != nil {
		common.ApiErrorMsg(c, err.Error())
		return
	}
	if strings.EqualFold(c.Query("mode"), "edit") {
		c.Set("relay_mode", relayconstant.RelayModeImagesEdits)
	} else {
		c.Set("relay_mode", relayconstant.RelayModeImagesGenerations)
	}
	perImageQuota, usingGroup, err := estimateImageStudioPerImageQuota(c, imageRequest)
	if err != nil {
		common.ApiErrorMsg(c, err.Error())
		return
	}
	estimatedQuota := estimateImageStudioBatchQuota(perImageQuota, count)
	resolvedGroup := usingGroup
	if autoGroup := c.GetString("auto_group"); autoGroup != "" {
		resolvedGroup = autoGroup
	}
	common.ApiSuccess(c, imageStudioEstimateResponse{
		EstimatedQuota: estimatedQuota,
		PerImageQuota:  perImageQuota,
		Count:          int(count),
		ResolvedGroup:  resolvedGroup,
	})
}

func CreateImageStudioTask(c *gin.Context) {
	if !common.DrawingEnabled {
		c.JSON(http.StatusForbidden, gin.H{"error": gin.H{"message": "image generation is disabled", "type": "invalid_request_error"}})
		return
	}
	if rejectImageStudioIfShuttingDown(c) {
		return
	}
	if c.GetBool("use_access_token") {
		common.ApiErrorMsg(c, "暂不支持使用 access token")
		return
	}

	request, err := helper.GetAndValidateRequest(c, types.RelayFormatOpenAIImage)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	imageRequest, ok := request.(*dto.ImageRequest)
	if !ok {
		common.ApiErrorMsg(c, "invalid image request")
		return
	}
	animation, err := parseStudioAnimation(c, imageRequest)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	if imageRequest.Stream != nil && *imageRequest.Stream {
		common.ApiErrorMsg(c, "AI 画室暂不支持流式图片响应")
		return
	}

	userID := c.GetInt("id")
	userCache, err := model.GetUserCache(userID)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	userCache.WriteContext(c)

	relayInfo, err := relaycommon.GenRelayInfo(c, types.RelayFormatOpenAIImage, request, nil)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	temporaryToken := &model.Token{
		UserId: userID,
		Name:   fmt.Sprintf("image-studio-%s", relayInfo.UsingGroup),
		Group:  relayInfo.UsingGroup,
	}
	if err := middleware.SetupContextForToken(c, temporaryToken); err != nil {
		common.ApiError(c, err)
		return
	}
	relayInfo.InitChannelMeta(c)

	bodyStorage, err := common.GetBodyStorage(c)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	body, err := bodyStorage.Bytes()
	if err != nil {
		common.ApiError(c, err)
		return
	}
	contentType := c.Request.Header.Get("Content-Type")
	requestID := c.GetString(common.RequestIdKey)

	imageCount, err := imageStudioRequestedCount(c, contentType, body, imageRequest.N)
	if err != nil {
		common.ApiErrorMsg(c, err.Error())
		return
	}
	if imageCount > imageStudioMaxTaskCount {
		common.ApiErrorMsg(c, fmt.Sprintf("生成数量不能超过 %d", imageStudioMaxTaskCount))
		return
	}
	if len(body) > imageStudioMaxBatchBodySize {
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": gin.H{"message": "批量图片请求体过大，请减少图片数量或上传文件大小", "type": "invalid_request_error"}})
		return
	}
	taskBodies, err := buildImageStudioTaskBodies(c, contentType, body, int(imageCount))
	if err != nil || len(taskBodies) == 0 {
		if err == nil {
			err = errors.New("empty image studio batch")
		}
		common.ApiError(c, err)
		return
	}

	// Funding hold at submit so concurrent batches cannot oversell quota/subscription.
	// Uses the same billing preference path as normal relay (subscription_first, etc.).
	perImageQuota, selectedGroup, err := estimateImageStudioPerImageQuota(c, imageRequest)
	if err != nil {
		common.ApiErrorMsg(c, err.Error())
		return
	}

	if selectedGroup != "" {
		relayInfo.UsingGroup = selectedGroup
	}
	batchID := "batch_" + common.GetUUID()
	now := time.Now().Unix()
	taskAction := constant.TaskActionImageGeneration
	requestMode := "generation"
	relayPath := "/v1/images/generations"
	if relayInfo.RelayMode == relayconstant.RelayModeImagesEdits {
		taskAction = constant.TaskActionImageEdit
		requestMode = "edit"
		relayPath = "/v1/images/edits"
	}

	// Every child reads the same immutable request body. This is essential for
	// large edit batches: a 50 MB reference payload is stored once, not 1000x.
	sharedBodyKey, err := service.StageImageStudioJobBody(batchID, taskBodies[0].ContentType, taskBodies[0].Body)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	priority := 10
	if imageCount <= constant.ImageStudioInteractiveBatchLimit {
		priority = 100
	}
	batch := &model.ImageStudioBatch{
		BatchID: batchID, UserID: userID, Mode: requestMode, Group: relayInfo.UsingGroup,
		Model: imageRequest.Model, Prompt: imageRequest.Prompt, Size: imageRequest.Size, Quality: imageRequest.Quality,
		TotalCount: int(imageCount), Priority: priority, Status: model.ImageStudioBatchStatusSubmitting,
		BodyKey: sharedBodyKey, ContentType: taskBodies[0].ContentType, RelayPath: relayPath,
	}
	tasks := make([]*model.Task, 0, len(taskBodies))
	for index := range taskBodies {
		childRequestID := imageStudioChildRequestID(requestID, index, len(taskBodies))
		task := model.InitTask(imageStudioTaskPlatform, relayInfo)
		task.CreatedAt = now
		task.UpdatedAt = now
		task.SubmitTime = now
		task.Status = model.TaskStatusQueued
		task.Progress = "0%"
		task.QueuePriority = priority*10_000 - index
		task.Action = taskAction
		task.Properties.Input = imageRequest.Prompt
		task.PrivateData.Key = ""
		task.PrivateData.RequestId = childRequestID
		task.PrivateData.NodeName = common.NodeName
		task.PrivateData.TokenId = 0
		task.SetData(imageStudioTaskPayload{Request: imageStudioRequestMeta{
			imageStudioAnimation: animation,
			Model:                imageRequest.Model,
			Prompt:               imageRequest.Prompt,
			Size:                 imageRequest.Size,
			Quality:              imageRequest.Quality,
			N:                    1,
			Mode:                 requestMode,
			Group:                relayInfo.UsingGroup,
			RequestID:            childRequestID,
			BatchID:              batchID,
			BatchIndex:           index + 1,
			BatchSize:            int(imageCount),
		}})

		task.PrivateData.StudioBodyKey = sharedBodyKey
		task.PrivateData.StudioContentType = taskBodies[0].ContentType
		task.PrivateData.StudioRelayPath = relayPath

		tasks = append(tasks, task)
	}
	if err := model.EnqueueImageStudioBatch(batch, tasks, perImageQuota, relayInfo.UserSetting.BillingPreference); err != nil {
		// Commit errors can be ambiguous. Never remove a body referenced by a
		// committed batch or independently compensate rolled-back reservations.
		stored, found, lookupErr := model.GetImageStudioBatch(userID, batchID)
		if lookupErr != nil || !found || stored.ID != batch.ID {
			if lookupErr == nil && !found {
				service.RemoveImageStudioJobBody(sharedBodyKey)
			}
			common.ApiError(c, err)
			return
		}
	}
	taskDTOs := make([]*taskdto.TaskDto, 0, len(tasks))
	for _, task := range tasks {
		taskDTOs = append(taskDTOs, relay.TaskModel2Dto(task))
	}
	responseTasks := taskDTOs
	if len(responseTasks) > constant.ImageStudioInteractiveBatchLimit {
		responseTasks = responseTasks[:constant.ImageStudioInteractiveBatchLimit]
	}
	common.ApiSuccess(c, gin.H{
		"batch_id":    batchID,
		"tasks":       responseTasks,
		"total_count": len(taskDTOs),
	})
	WakeImageStudioWorkers()
}

func imageStudioChildRequestID(parent string, index int, total int) string {
	if total <= 1 {
		if parent != "" {
			return parent
		}
		return common.NewRequestId()
	}
	if parent == "" {
		parent = common.NewRequestId()
	}
	return fmt.Sprintf("%s-%02d", parent, index+1)
}

// runImageStudioClaimedTask executes one durable job already claimed by a worker.
func runImageStudioClaimedTask(task *model.Task) {
	if task == nil {
		return
	}
	defer func() {
		if recovered := recover(); recovered != nil {
			reason := fmt.Sprintf("后台任务异常: %v", recovered)
			logger.LogError(context.Background(), fmt.Sprintf("image studio task %s panic: %s\n%s", task.TaskID, reason, string(debug.Stack())))
			failAndRefundImageStudioTask(task, reason)
		}
		service.ReleaseImageStudioJobBodyForTask(task)
	}()

	contentType := task.PrivateData.StudioContentType
	bodyKey := task.PrivateData.StudioBodyKey
	relayPath := task.PrivateData.StudioRelayPath
	if relayPath == "" {
		relayPath = "/v1/images/generations"
	}
	bodyCT, body, err := service.LoadImageStudioJobBody(bodyKey)
	if err != nil {
		failAndRefundImageStudioTask(task, "加载任务请求失败: "+err.Error())
		return
	}
	if contentType == "" {
		contentType = bodyCT
	}

	var meta imageStudioTaskPayload
	_ = common.Unmarshal(task.Data, &meta)
	modelName := strings.TrimSpace(meta.Request.Model)
	groupName := strings.TrimSpace(task.Group)
	if groupName == "" {
		groupName = strings.TrimSpace(meta.Request.Group)
	}

	timeoutMinutes := service.ImageStudioTaskTimeoutMinutes()
	taskCtx, cancelTask := context.WithTimeout(context.Background(), time.Duration(timeoutMinutes)*time.Minute)
	defer cancelTask()

	c, responseWriter, err := buildImageStudioExecutionContext(taskCtx, task, relayPath, contentType, body, groupName, modelName)
	if err != nil {
		failAndRefundImageStudioTask(task, "初始化任务上下文失败: "+err.Error())
		return
	}
	defer common.CleanupBodyStorage(c)
	defer responseWriter.Close()

	billing := service.BindStudioTask(c, task)
	c.Set(string(constant.ContextKeyImageStudioStrictB64), true)

	payload, usage, _, relayErr := executeImageStudioRelay(c, responseWriter, task)
	if relayErr != nil || payload == nil {
		reason := "上游未返回图片"
		if relayErr != nil {
			reason = relayErr.Error()
		}
		if errors.Is(taskCtx.Err(), context.DeadlineExceeded) {
			reason = fmt.Sprintf("AI 画室任务超时（%d分钟），上游在限制时间内未完成", timeoutMinutes)
		}
		failAndRefundImageStudioTask(task, reason)
		return
	}

	var previous imageStudioTaskPayload
	if err := common.Unmarshal(task.Data, &previous); err != nil {
		logger.LogError(c, err.Error())
		return
	}
	if previous.Plugin != nil {
		previous.Plugin.Settled = true
	}
	task.SetData(imageStudioTaskPayload{Request: previous.Request, Response: payload, Usage: usage, Plugin: previous.Plugin})
	task.StudioTarget = billing.Target
	if err := model.AdvanceStudioTask(task, model.StudioResult); err != nil {
		logger.LogError(c, fmt.Sprintf("studio task %s result checkpoint failed: %s", task.TaskID, err))
		return
	}
	if service.PublishStudioResult(task) && billing.AfterPublish != nil {
		billing.AfterPublish()
	}
}

func buildImageStudioExecutionContext(ctx context.Context, task *model.Task, relayPath, contentType string, body []byte, groupName, modelName string) (*gin.Context, *imageStudioResponseWriter, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, relayPath, bytes.NewReader(body))
	if err != nil {
		return nil, nil, err
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if task.PrivateData.RequestId != "" {
		req.Header.Set("X-Request-Id", task.PrivateData.RequestId)
	}
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	responseWriter, err := newImageStudioResponseWriter(c.Writer, task)
	if err != nil {
		return nil, nil, err
	}
	c.Writer = responseWriter
	c.Request = req
	c.Keys = make(map[string]any, 16)
	c.Set(common.RequestIdKey, task.PrivateData.RequestId)
	c.Set("id", task.UserId)

	userCache, err := model.GetUserCache(task.UserId)
	if err != nil {
		responseWriter.Close()
		return nil, nil, err
	}
	userCache.WriteContext(c)

	temporaryToken := &model.Token{
		UserId: task.UserId,
		Name:   fmt.Sprintf("image-studio-%s", groupName),
		Group:  groupName,
	}
	if err := middleware.SetupContextForToken(c, temporaryToken); err != nil {
		responseWriter.Close()
		return nil, nil, err
	}
	if groupName != "" {
		common.SetContextKey(c, constant.ContextKeyUsingGroup, groupName)
	}

	// Fresh channel selection at execution time keeps unhealthy channels out of
	// durable jobs that may have waited in QUEUED after a restart.
	retry := 0
	var checkpoint imageStudioTaskPayload
	_ = common.Unmarshal(task.Data, &checkpoint)
	var channel *model.Channel
	if checkpoint.Plugin != nil {
		channel, err = model.GetChannelById(task.ChannelId, true)
		if err == nil && channel.Status != common.ChannelStatusEnabled {
			err = errors.New("the image task channel is disabled")
		}
	} else {
		var channelErr error
		channel, _, channelErr = service.CacheGetRandomSatisfiedChannel(&service.RetryParam{
			Ctx: c, TokenGroup: groupName, ModelName: modelName, RequestPath: relayPath, Retry: &retry,
		})
		if channelErr != nil {
			err = channelErr
		}
	}
	if err != nil {
		responseWriter.Close()
		return nil, nil, err
	}
	if setupErr := middleware.SetupContextForSelectedChannel(c, channel, modelName); setupErr != nil {
		responseWriter.Close()
		return nil, nil, setupErr
	}

	storage, err := common.CreateBodyStorage(body)
	if err != nil {
		responseWriter.Close()
		return nil, nil, err
	}
	c.Set(common.KeyBodyStorage, storage)
	return c, responseWriter, nil
}

func executeImageStudioRelay(c *gin.Context, responseWriter *imageStudioResponseWriter, task *model.Task) (any, *dto.Usage, int, error) {
	if handled, err := executeImageStudioPlugin(c, responseWriter, task); handled || err != nil {
		if err != nil {
			return nil, nil, 0, err
		}
		payload, usage, parseErr := responseWriter.Process()
		return payload, usage, task.Quota, parseErr
	}
	Relay(c, types.RelayFormatOpenAIImage)
	if responseWriter.exceeded {
		return nil, nil, 0, errors.New("上游图片响应超过 AI 画室大小限制")
	}
	status := responseWriter.Status()
	if status < http.StatusOK || status >= http.StatusMultipleChoices {
		response, err := responseWriter.readSmallResponse()
		if err != nil {
			return nil, nil, 0, err
		}
		return nil, nil, 0, parseImageStudioRelayError(status, response)
	}
	payload, usage, err := responseWriter.Process()
	if err != nil {
		return nil, nil, 0, err
	}
	return payload, usage, task.Quota, nil
}

func parseImageStudioRelayError(status int, data []byte) error {
	var response struct {
		Error *struct {
			Message string `json:"message"`
		} `json:"error"`
		Message string `json:"message"`
	}
	if len(data) > 0 && common.Unmarshal(data, &response) == nil {
		if response.Error != nil && strings.TrimSpace(response.Error.Message) != "" {
			return fmt.Errorf("图片生成失败（HTTP %d）: %s", status, strings.TrimSpace(response.Error.Message))
		}
		if strings.TrimSpace(response.Message) != "" {
			return fmt.Errorf("图片生成失败（HTTP %d）: %s", status, strings.TrimSpace(response.Message))
		}
	}
	return fmt.Errorf("图片生成失败（HTTP %d）", status)
}

func failAndRefundImageStudioTask(task *model.Task, reason string) {
	if task == nil {
		return
	}
	if task.StudioPhase == model.StudioSending || task.StudioPhase == model.StudioPolling || task.StudioPhase == model.StudioResult {
		logger.LogWarn(context.Background(), fmt.Sprintf("studio task %s awaiting reconciliation (phase=%s)", task.TaskID, task.StudioPhase))
		return
	}
	if failImageStudioTask(task, reason) {
		cleanupImageStudioTaskAssets(context.Background(), task)
		if task.Quota > 0 {
			_, _ = service.RefundImageStudioTaskQuotaOnce(context.Background(), task, reason)
		}
	}
}

func failImageStudioTask(task *model.Task, reason string) bool {
	if task == nil || task.Status == model.TaskStatusFailure || task.Status == model.TaskStatusSuccess {
		return false
	}
	fromStatus := task.Status
	reason = strings.TrimSpace(reason)
	if reason == "" {
		reason = "生成失败，后台任务未返回错误详情"
	}
	task.Status = model.TaskStatusFailure
	task.Progress = "100%"
	task.FailReason = reason
	task.FinishTime = time.Now().Unix()
	task.UpdatedAt = task.FinishTime
	won, err := task.UpdateWithStatus(fromStatus)
	if err != nil {
		logger.LogError(context.Background(), fmt.Sprintf("image studio fail task %s update failed: %s", task.TaskID, err.Error()))
		return false
	}
	return won
}
