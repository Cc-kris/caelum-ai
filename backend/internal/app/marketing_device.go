package app

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"

	"gorm.io/gorm"
)

const (
	MaxActiveDevicesPerUser = repository.MaxActiveMarketingDevicesPerUser
	PairingCodeTTL          = 5 * time.Minute
	DeviceTokenTTL          = 30 * 24 * time.Hour

	pairingCodeAlphabet   = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789" // 32 chars, excludes 0/O/1/I
	pairingCodeLength     = 8
	deviceTokenByteLength = 32
)

type MarketingPairingCodeResult struct {
	Code      string    `json:"code"`
	ExpiresAt time.Time `json:"expiresAt"`
}

type MarketingDevicePairRequest struct {
	Code             string `json:"code"`
	DeviceName       string `json:"deviceName"`
	BrowserInfo      string `json:"browserInfo"`
	ExtensionVersion string `json:"extensionVersion"`
}

type MarketingDevicePairResult struct {
	DeviceID    string    `json:"deviceId"`
	DeviceToken string    `json:"deviceToken"`
	ExpiresAt   time.Time `json:"expiresAt"`
}

type MarketingDeviceJobView struct {
	ID              string         `json:"id"`
	JobID           string         `json:"jobId"`
	ScheduleID      string         `json:"scheduleId"`
	CampaignID      string         `json:"campaignId,omitempty"`
	Platform        string         `json:"platform"`
	PlatformKey     string         `json:"platformKey"`
	Status          string         `json:"status"`
	Attempt         int            `json:"attempt"`
	Title           string         `json:"title,omitempty"`
	Content         string         `json:"content,omitempty"`
	Hashtags        []string       `json:"hashtags"`
	MediaResourceID string         `json:"mediaResourceId,omitempty"`
	CoverResourceID string         `json:"coverResourceId,omitempty"`
	Payload         map[string]any `json:"payload,omitempty"`
	PayloadJSON     string         `json:"payloadJson,omitempty"`
	CreatedAt       time.Time      `json:"createdAt"`
	UpdatedAt       time.Time      `json:"updatedAt"`
}

type MarketingDevicePollResult struct {
	Jobs           []MarketingDeviceJobView `json:"jobs"`
	TokenExpiresAt time.Time                `json:"tokenExpiresAt"`
	ServerTime     time.Time                `json:"serverTime"`
}

type MarketingDeviceJobClaimResult struct {
	Job MarketingDeviceJobView `json:"job"`
}

type MarketingDeviceJobAckRequest struct {
	Status  string `json:"status"`
	Step    string `json:"step"`
	Message string `json:"message"`
}

type MarketingDeviceJobAckResult struct {
	Job              model.PublishJob `json:"job"`
	ConfirmExpiresAt *time.Time       `json:"confirmExpiresAt,omitempty"`
}

type MarketingDeviceJobReportLog struct {
	Level   string `json:"level,omitempty"`
	Step    string `json:"step,omitempty"`
	Message string `json:"message"`
}

func (l *MarketingDeviceJobReportLog) UnmarshalJSON(data []byte) error {
	var text string
	if err := json.Unmarshal(data, &text); err == nil {
		l.Level = "info"
		l.Message = strings.TrimSpace(text)
		return nil
	}
	type alias struct {
		Level   string `json:"level"`
		Step    string `json:"step"`
		Message string `json:"message"`
	}
	var obj alias
	if err := json.Unmarshal(data, &obj); err != nil {
		return err
	}
	l.Level = strings.TrimSpace(obj.Level)
	l.Step = strings.TrimSpace(obj.Step)
	l.Message = strings.TrimSpace(obj.Message)
	return nil
}

type MarketingDeviceJobReportRequest struct {
	Status       string                        `json:"status"`
	PublishedURL string                        `json:"publishedUrl,omitempty"`
	ErrorMessage string                        `json:"errorMessage,omitempty"`
	Logs         []MarketingDeviceJobReportLog `json:"logs,omitempty"`
}

type MarketingDeviceJobReportResult struct {
	Job model.PublishJob `json:"job"`
}

func hashMarketingDeviceToken(raw string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(raw)))
	return hex.EncodeToString(sum[:])
}

func generateMarketingPairingCode() (string, error) {
	buf := make([]byte, pairingCodeLength)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	out := make([]byte, pairingCodeLength)
	for i, b := range buf {
		out[i] = pairingCodeAlphabet[int(b)%len(pairingCodeAlphabet)]
	}
	return string(out), nil
}

func generateMarketingDeviceToken() (plaintext string, tokenHash string, err error) {
	raw := make([]byte, deviceTokenByteLength)
	if _, err := rand.Read(raw); err != nil {
		return "", "", err
	}
	plaintext = base64.RawURLEncoding.EncodeToString(raw)
	return plaintext, hashMarketingDeviceToken(plaintext), nil
}

func normalizeMarketingPairingCode(raw string) string {
	cleaned := strings.ToUpper(strings.TrimSpace(raw))
	cleaned = strings.ReplaceAll(cleaned, "-", "")
	cleaned = strings.ReplaceAll(cleaned, " ", "")
	return cleaned
}

func (s *Service) CreateMarketingDevicePairingCode(userID string) (*MarketingPairingCodeResult, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, Unauthorized("请先登录")
	}
	now := time.Now()
	expiresAt := now.Add(PairingCodeTTL)

	var lastErr error
	for attempt := 0; attempt < 5; attempt++ {
		code, err := generateMarketingPairingCode()
		if err != nil {
			return nil, err
		}
		pairing := &model.MarketingDevicePairing{
			ID:        newID(),
			UserID:    userID,
			Code:      code,
			Status:    model.MarketingPairingStatusPending,
			ExpiresAt: expiresAt,
			CreatedAt: now,
			UpdatedAt: now,
		}
		if err := s.repo.CreateMarketingDevicePairing(pairing); err != nil {
			lastErr = err
			continue
		}
		return &MarketingPairingCodeResult{
			Code:      pairing.Code,
			ExpiresAt: pairing.ExpiresAt,
		}, nil
	}
	return nil, lastErr
}

// PairMarketingDevice consumes a one-time 8-character pairing code, enforces
// MaxActiveDevicesPerUser, stores only the SHA-256 hash of the generated bearer
// token, and returns the plaintext token once.
func (s *Service) PairMarketingDevice(req MarketingDevicePairRequest) (*MarketingDevicePairResult, error) {
	if s == nil || s.repo == nil {
		return nil, BadAuthRequest("营销服务未初始化")
	}
	code := normalizeMarketingPairingCode(req.Code)
	if len(code) != pairingCodeLength {
		return nil, BadAuthRequest("请输入有效的 8 位配对码")
	}
	deviceName := strings.TrimSpace(req.DeviceName)
	if deviceName == "" {
		deviceName = "Caelum Marketing Browser"
	}
	deviceName = truncateRunes(deviceName, 160)
	browserInfo := truncateRunes(strings.TrimSpace(req.BrowserInfo), 240)
	extVersion := truncateRunes(strings.TrimSpace(req.ExtensionVersion), 48)

	plaintext, tokenHash, err := generateMarketingDeviceToken()
	if err != nil {
		return nil, err
	}

	now := time.Now()
	expiresAt := now.Add(DeviceTokenTTL)
	device := &model.MarketingDevice{
		ID:               newID(),
		DeviceName:       deviceName,
		BrowserInfo:      browserInfo,
		ExtensionVersion: extVersion,
		TokenHash:        tokenHash,
		TokenExpiresAt:   expiresAt,
		LastSeenAt:       &now,
		Status:           model.MarketingDeviceStatusActive,
	}

	created, err := s.repo.PairMarketingDeviceAtomically(code, MaxActiveDevicesPerUser, now, device)
	if err != nil {
		switch {
		case errors.Is(err, repository.ErrMarketingPairingInvalid):
			return nil, BadAuthRequest("配对码无效")
		case errors.Is(err, repository.ErrMarketingPairingUsed):
			return nil, BadAuthRequest("配对码已使用")
		case errors.Is(err, repository.ErrMarketingPairingExpired):
			return nil, BadAuthRequest("配对码已过期")
		case errors.Is(err, repository.ErrMarketingDeviceLimitExceeded):
			return nil, BadAuthRequest("活跃设备数量已达上限（最多 5 台），请先解绑旧设备")
		default:
			return nil, err
		}
	}

	return &MarketingDevicePairResult{
		DeviceID:    created.ID,
		DeviceToken: plaintext,
		ExpiresAt:   created.TokenExpiresAt,
	}, nil
}

// AuthenticateMarketingDeviceToken validates a raw bearer token against the
// stored SHA-256 hash, device status, and expiration timestamp.
func (s *Service) AuthenticateMarketingDeviceToken(rawToken string) (*model.MarketingDevice, error) {
	if s == nil || s.repo == nil {
		return nil, Unauthorized("设备鉴权服务未就绪")
	}
	trimmed := strings.TrimSpace(rawToken)
	if trimmed == "" {
		return nil, Unauthorized("缺少设备访问令牌")
	}
	tokenHash := hashMarketingDeviceToken(trimmed)
	device, err := s.repo.GetMarketingDeviceByTokenHash(tokenHash)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, Unauthorized("设备令牌无效或已解绑")
	}
	if err != nil {
		return nil, err
	}
	if device.Status != model.MarketingDeviceStatusActive {
		return nil, Unauthorized("设备已解绑或吊销，请重新配对")
	}
	if !device.TokenExpiresAt.After(time.Now()) {
		return nil, Unauthorized("设备令牌已过期，请重新配对")
	}
	return device, nil
}

// PollMarketingDeviceJobs updates heartbeat/sliding expiry and returns pending
// publish jobs for the device without mutating job state.
func (s *Service) PollMarketingDeviceJobs(device *model.MarketingDevice) (*MarketingDevicePollResult, error) {
	if device == nil {
		return nil, Unauthorized("设备未授权")
	}
	now := time.Now()
	nextExpiry := now.Add(DeviceTokenTTL)
	if err := s.repo.TouchMarketingDeviceHeartbeatAndRenew(device.ID, now, nextExpiry); err != nil {
		return nil, err
	}
	jobs, err := s.repo.ListPendingPublishJobsForDevice(device.ID, device.UserID, 20)
	if err != nil {
		return nil, err
	}
	views := make([]MarketingDeviceJobView, 0, len(jobs))
	for _, job := range jobs {
		views = append(views, s.buildMarketingDeviceJobView(job))
	}
	return &MarketingDevicePollResult{
		Jobs:           views,
		TokenExpiresAt: nextExpiry,
		ServerTime:     now,
	}, nil
}

func (s *Service) buildMarketingDeviceJobView(job model.PublishJob) MarketingDeviceJobView {
	view := MarketingDeviceJobView{
		ID:          job.ID,
		JobID:       job.ID,
		ScheduleID:  job.ScheduleID,
		CampaignID:  job.CampaignID,
		Platform:    job.PlatformKey,
		PlatformKey: job.PlatformKey,
		Status:      job.Status,
		Attempt:     job.Attempt,
		Hashtags:    []string{},
		PayloadJSON: job.PayloadJSON,
		CreatedAt:   job.CreatedAt,
		UpdatedAt:   job.UpdatedAt,
	}
	if strings.TrimSpace(job.PayloadJSON) != "" {
		var payload map[string]any
		if err := json.Unmarshal([]byte(job.PayloadJSON), &payload); err == nil && payload != nil {
			view.Payload = payload
			view.Title = stringField(payload, "title")
			view.Content = firstNonEmpty(stringField(payload, "content"), stringField(payload, "description"))
			view.Hashtags = extractMarketingStringSlice(payload, "hashtags", "tags")
			view.CoverResourceID = stringField(payload, "coverResourceId")
			view.MediaResourceID = firstNonEmpty(
				stringField(payload, "mediaResourceId"),
				stringField(payload, "videoResourceId"),
			)
		}
	}
	if view.MediaResourceID == "" && job.CampaignID != "" && s != nil && s.repo != nil {
		if assets, err := s.repo.ListMarketingAssets(job.CampaignID); err == nil && len(assets) > 0 {
			view.MediaResourceID = assets[0].ResourceID
		}
	}
	return view
}

func extractMarketingStringSlice(m map[string]any, keys ...string) []string {
	for _, k := range keys {
		raw, ok := m[k]
		if !ok || raw == nil {
			continue
		}
		switch vals := raw.(type) {
		case []string:
			return vals
		case []any:
			out := make([]string, 0, len(vals))
			for _, item := range vals {
				if s, ok := item.(string); ok && strings.TrimSpace(s) != "" {
					out = append(out, strings.TrimSpace(s))
				}
			}
			if len(out) > 0 {
				return out
			}
		}
	}
	return []string{}
}

// ClaimMarketingDeviceJob performs an atomic CAS claim on a pending job.
// Concurrent duplicate claims receive HTTP 409 Conflict.
func (s *Service) ClaimMarketingDeviceJob(device *model.MarketingDevice, jobID string) (*MarketingDeviceJobClaimResult, error) {
	if device == nil {
		return nil, Unauthorized("设备未授权")
	}
	id := strings.TrimSpace(jobID)
	if id == "" {
		return nil, BadAuthRequest("发布作业 ID 不能为空")
	}
	now := time.Now()
	claimed, err := s.repo.ClaimPublishJobCAS(id, device.ID, now)
	if errors.Is(err, repository.ErrPublishJobClaimConflict) {
		return nil, NewAppError(http.StatusConflict, "发布作业已被认领或状态已变更")
	}
	if err != nil {
		return nil, err
	}
	_ = s.repo.TouchMarketingDeviceHeartbeat(device.ID, now)
	return &MarketingDeviceJobClaimResult{
		Job: s.buildMarketingDeviceJobView(*claimed),
	}, nil
}

// AckMarketingDeviceJob advances a claimed job to publishing or awaiting_user_confirm.
func (s *Service) AckMarketingDeviceJob(device *model.MarketingDevice, jobID string, req MarketingDeviceJobAckRequest) (*MarketingDeviceJobAckResult, error) {
	if device == nil {
		return nil, Unauthorized("设备未授权")
	}
	status := strings.ToLower(strings.TrimSpace(req.Status))
	if status != model.PublishJobStatusPublishing && status != model.PublishJobStatusAwaitingUserConfirm {
		return nil, BadAuthRequest("ack 状态仅支持 publishing 或 awaiting_user_confirm")
	}
	now := time.Now()
	var confirmExpiresAt *time.Time
	if status == model.PublishJobStatusAwaitingUserConfirm {
		exp := now.Add(model.UserConfirmGracePeriod)
		confirmExpiresAt = &exp
	}
	updated, err := s.repo.AckPublishJob(strings.TrimSpace(jobID), device.ID, status, confirmExpiresAt, req.Step, req.Message, now)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("发布作业不存在")
	}
	if errors.Is(err, repository.ErrPublishJobStateConflict) {
		return nil, NewAppError(http.StatusConflict, "发布作业当前状态不支持 ack")
	}
	if err != nil {
		return nil, err
	}
	_ = s.repo.TouchMarketingDeviceHeartbeat(device.ID, now)
	return &MarketingDeviceJobAckResult{
		Job:              *updated,
		ConfirmExpiresAt: confirmExpiresAt,
	}, nil
}

func sanitizeMarketingPublishedURL(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return ""
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return ""
	}
	return trimmed
}

// ReportMarketingDeviceJob records published or failed outcome, updates the
// schedule, and appends execution logs atomically.
func (s *Service) ReportMarketingDeviceJob(device *model.MarketingDevice, jobID string, req MarketingDeviceJobReportRequest) (*MarketingDeviceJobReportResult, error) {
	if device == nil {
		return nil, Unauthorized("设备未授权")
	}
	status := strings.ToLower(strings.TrimSpace(req.Status))
	if status != model.PublishJobStatusPublished && status != model.PublishJobStatusFailed {
		return nil, BadAuthRequest("report 状态仅支持 published 或 failed")
	}
	now := time.Now()
	logs := make([]model.PublishJobLog, 0, len(req.Logs))
	for _, entry := range req.Logs {
		if strings.TrimSpace(entry.Message) == "" {
			continue
		}
		level := strings.ToLower(strings.TrimSpace(entry.Level))
		switch level {
		case "info", "warn", "error":
		default:
			level = "info"
		}
		logs = append(logs, model.PublishJobLog{
			ID:        newID(),
			Level:     level,
			Step:      truncateRunes(strings.TrimSpace(entry.Step), 64),
			Message:   strings.TrimSpace(entry.Message),
			CreatedAt: now,
		})
	}
	publishedURL := ""
	errorMessage := ""
	if status == model.PublishJobStatusPublished {
		publishedURL = sanitizeMarketingPublishedURL(req.PublishedURL)
	} else {
		errorMessage = strings.TrimSpace(req.ErrorMessage)
	}

	updated, err := s.repo.ReportPublishJob(strings.TrimSpace(jobID), device.ID, status, publishedURL, errorMessage, logs, now)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("发布作业不存在")
	}
	if errors.Is(err, repository.ErrPublishJobStateConflict) {
		return nil, NewAppError(http.StatusConflict, "发布作业已处于终态，不可重复上报")
	}
	if err != nil {
		return nil, err
	}
	_ = s.repo.TouchMarketingDeviceHeartbeat(device.ID, now)
	return &MarketingDeviceJobReportResult{
		Job: *updated,
	}, nil
}

func payloadReferencesResource(payloadJSON string, resourceID string) bool {
	if strings.TrimSpace(payloadJSON) == "" || strings.TrimSpace(resourceID) == "" {
		return false
	}
	var payload map[string]any
	if err := json.Unmarshal([]byte(payloadJSON), &payload); err != nil || payload == nil {
		return false
	}
	for _, key := range []string{"coverResourceId", "mediaResourceId", "videoResourceId", "resourceId"} {
		if stringField(payload, key) == resourceID {
			return true
		}
	}
	if rawAssets, ok := payload["assets"].([]any); ok {
		for _, item := range rawAssets {
			if m, ok := item.(map[string]any); ok {
				if stringField(m, "resourceId") == resourceID {
					return true
				}
			} else if s, ok := item.(string); ok && strings.TrimSpace(s) == resourceID {
				return true
			}
		}
	}
	return false
}

// AuthorizeMarketingDeviceMedia verifies that resourceID is explicitly
// referenced by an active publish job assigned to device.
func (s *Service) AuthorizeMarketingDeviceMedia(device *model.MarketingDevice, resourceID string) error {
	if device == nil {
		return Unauthorized("设备未授权")
	}
	rid := strings.TrimSpace(resourceID)
	if rid == "" {
		return Forbidden("无权访问该媒体资源")
	}
	activeJobs, err := s.repo.ListActivePublishJobsForDevice(device.ID, device.UserID)
	if err != nil {
		return err
	}
	if len(activeJobs) == 0 {
		return Forbidden("当前设备无活跃发布作业，无权访问媒体资源")
	}

	campaignSeen := make(map[string]bool, len(activeJobs))
	campaignIDs := make([]string, 0, len(activeJobs))
	for _, job := range activeJobs {
		if payloadReferencesResource(job.PayloadJSON, rid) {
			return nil
		}
		if job.CampaignID != "" && !campaignSeen[job.CampaignID] {
			campaignSeen[job.CampaignID] = true
			campaignIDs = append(campaignIDs, job.CampaignID)
		}
		if job.CampaignID != "" && job.PlatformKey != "" {
			matched, err := s.repo.HasMarketingDraftCover(device.UserID, job.CampaignID, job.PlatformKey, rid)
			if err != nil {
				return err
			}
			if matched {
				return nil
			}
		}
	}

	if len(campaignIDs) > 0 {
		matched, err := s.repo.HasMarketingAssetInCampaigns(device.UserID, campaignIDs, rid)
		if err != nil {
			return err
		}
		if matched {
			return nil
		}
	}
	return Forbidden("当前设备无权访问该媒体资源（未绑定活跃发布作业）")
}

// OpenMarketingDeviceMedia authorizes job-scoped access and opens the resource
// stream (supporting HTTP Range 206 for both local seekers and OSS).
func (s *Service) OpenMarketingDeviceMedia(device *model.MarketingDevice, resourceID string, rangeHeader string) (*ResourceStream, error) {
	if err := s.AuthorizeMarketingDeviceMedia(device, resourceID); err != nil {
		return nil, err
	}
	rid := strings.TrimSpace(resourceID)
	stream, err := s.OpenResourceRange(device.UserID, rid, rangeHeader)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("媒体资源不存在")
	}
	return stream, err
}
