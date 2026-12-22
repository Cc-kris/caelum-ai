package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"yingce/backend/internal/model"

	"gorm.io/gorm"
)

const (
	MarketingSettingScopeGlobal = "global"

	marketingDeviceOnlineWindow    = 2 * time.Minute
	marketingSchedulePollInterval  = 30 * time.Second
	marketingScheduleScanLimit     = 100
	marketingAdaptMaxOutputTokens  = 2048
	marketingOfflineExpiredMessage = "目标设备离线超过 30 分钟，已自动停止自动发布防止积压误发"
	marketingWaitingDeviceMessage  = "目标设备当前离线，进入 30 分钟离线宽限等待窗口"
	marketingConfirmExpiredMessage = "等待人工确认超时，已自动停止发布防止误发"
)

type MarketingPlatformRules struct {
	TitleMinRunes     int      `json:"titleMinRunes"`
	TitleMaxRunes     int      `json:"titleMaxRunes"`
	ContentMinRunes   int      `json:"contentMinRunes"`
	ContentMaxRunes   int      `json:"contentMaxRunes"`
	MaxHashtags       int      `json:"maxHashtags"`
	MaxImages         int      `json:"maxImages"`
	AllowVideo        bool     `json:"allowVideo"`
	MaxDurationSec    int      `json:"maxDurationSec"`
	MaxVideoSizeMB    int      `json:"maxVideoSizeMB"`
	CoverRatios       []string `json:"coverRatios"`
	AcceptedMimeTypes []string `json:"acceptedMimeTypes"`
	StyleHint         string   `json:"styleHint,omitempty"`
}

type MarketingAssetInput struct {
	ResourceID   string         `json:"resourceId"`
	Kind         string         `json:"kind"`
	SortOrder    int            `json:"sortOrder"`
	Metadata     map[string]any `json:"metadata,omitempty"`
	MetadataJSON string         `json:"metadataJson,omitempty"`
}

type MarketingCampaignInput struct {
	Title          string                `json:"title"`
	ProductSummary string                `json:"productSummary"`
	Source         map[string]any        `json:"source,omitempty"`
	SourceJSON     string                `json:"sourceJson,omitempty"`
	Status         string                `json:"status,omitempty"`
	Assets         []MarketingAssetInput `json:"assets,omitempty"`
	ReplaceAssets  *bool                 `json:"replaceAssets,omitempty"`
}

type MarketingCampaignDetail struct {
	model.MarketingCampaign
	Assets []model.MarketingAsset         `json:"assets"`
	Drafts []model.MarketingPlatformDraft `json:"drafts"`
}

type MarketingCampaignListResult struct {
	Items    []MarketingCampaignDetail `json:"items"`
	Total    int64                     `json:"total"`
	Page     int                       `json:"page"`
	PageSize int                       `json:"pageSize"`
}

type MarketingDraftInput struct {
	Title           string         `json:"title"`
	Content         string         `json:"content"`
	Tags            []string       `json:"tags"`
	CoverResourceID string         `json:"coverResourceId"`
	Extra           map[string]any `json:"extra,omitempty"`
}

type MarketingAdaptRequest struct {
	Platforms []string `json:"platforms"`
	ModelID   string   `json:"modelId,omitempty"`
}

type MarketingAdaptResult struct {
	CampaignID           string                         `json:"campaignId"`
	ModelID              string                         `json:"modelId,omitempty"`
	BillingOrderID       string                         `json:"billingOrderId,omitempty"`
	QuotedMicrocredits   int64                          `json:"quotedMicrocredits"`
	ActualMicrocredits   int64                          `json:"actualMicrocredits"`
	RefundedMicrocredits int64                          `json:"refundedMicrocredits"`
	InputTokens          int64                          `json:"inputTokens"`
	OutputTokens         int64                          `json:"outputTokens"`
	Drafts               []model.MarketingPlatformDraft `json:"drafts"`
}

type PublishScheduleCreateInput struct {
	CampaignID  string         `json:"campaignId"`
	DraftID     string         `json:"draftId,omitempty"`
	PlatformKey string         `json:"platformKey"`
	DeviceID    string         `json:"deviceId"`
	ScheduledAt time.Time      `json:"scheduledAt"`
	Status      string         `json:"status,omitempty"`
	Payload     map[string]any `json:"payload,omitempty"`
}

type PublishScheduleUpdateInput struct {
	DraftID     *string        `json:"draftId,omitempty"`
	PlatformKey *string        `json:"platformKey,omitempty"`
	DeviceID    *string        `json:"deviceId,omitempty"`
	ScheduledAt *time.Time     `json:"scheduledAt,omitempty"`
	Status      *string        `json:"status,omitempty"`
	Payload     map[string]any `json:"payload,omitempty"`
}

type PublishScheduleListResult struct {
	Items    []model.PublishSchedule `json:"items"`
	Total    int64                   `json:"total"`
	Page     int                     `json:"page"`
	PageSize int                     `json:"pageSize"`
}

type PublishScheduleJobsResult struct {
	Schedule model.PublishSchedule `json:"schedule"`
	Jobs     []model.PublishJob    `json:"jobs"`
	Logs     []model.PublishJobLog `json:"logs"`
}

type PublishJobRetryInput struct {
	ScheduledAt *time.Time `json:"scheduledAt,omitempty"`
}

type PublishJobRetryResult struct {
	Schedule model.PublishSchedule `json:"schedule"`
	Job      *model.PublishJob     `json:"job,omitempty"`
	Mode     string                `json:"mode"` // dispatched | waiting_device | scheduled
}

type AdminMarketingPlatformPatch struct {
	PlatformKey string                  `json:"platformKey"`
	Name        *string                 `json:"name,omitempty"`
	Enabled     *bool                   `json:"enabled,omitempty"`
	SortOrder   *int                    `json:"sortOrder,omitempty"`
	Rules       *MarketingPlatformRules `json:"rules,omitempty"`
}

type AdminMarketingSettingsView struct {
	Setting   model.MarketingModelSetting     `json:"setting"`
	Platforms []model.MarketingPlatformConfig `json:"platforms"`
}

type AdminMarketingSettingsInput struct {
	CopyModelID  string                        `json:"copyModelId"`
	CoverModelID string                        `json:"coverModelId"`
	ConfigJSON   string                        `json:"configJson"`
	Platforms    []AdminMarketingPlatformPatch `json:"platforms,omitempty"`
}

type AdminMarketingDeviceListResult struct {
	Items    []model.MarketingDevice `json:"items"`
	Total    int64                   `json:"total"`
	Page     int                     `json:"page"`
	PageSize int                     `json:"pageSize"`
}

type MarketingScheduleTickStats struct {
	DispatchedFromScheduled int
	MovedToWaitingDevice    int
	DispatchedFromWaiting   int
	ExpiredOffline          int
	ExpiredConfirm          int
	ExpiredPairings         int64
}

type marketingAdaptedCopy struct {
	Title   string   `json:"title"`
	Content string   `json:"content"`
	Tags    []string `json:"tags"`
}

type marketingCopyModelResponse struct {
	RawText           string
	ProviderRequestID string
	InputTokens       int64
	OutputTokens      int64
	CachedTokens      int64
	CacheWriteTokens  int64
}

func defaultMarketingPlatforms() []model.MarketingPlatformConfig {
	videoMimes := []string{"video/mp4", "video/quicktime"}
	imageVideoMimes := []string{"image/jpeg", "image/png", "image/webp", "video/mp4", "video/quicktime"}
	specs := []struct {
		key   string
		name  string
		sort  int
		rules MarketingPlatformRules
	}{
		{
			key:  "douyin",
			name: "抖音",
			sort: 1,
			rules: MarketingPlatformRules{
				TitleMinRunes: 1, TitleMaxRunes: 30, ContentMinRunes: 0, ContentMaxRunes: 1000,
				MaxHashtags: 5, MaxImages: 35, AllowVideo: true, MaxDurationSec: 1800, MaxVideoSizeMB: 4096,
				CoverRatios: []string{"3:4", "4:3"}, AcceptedMimeTypes: imageVideoMimes,
				StyleHint: "前 3 秒突出痛点或场景，节奏紧凑，话题精炼不超过 5 个，禁止站外导流链接。",
			},
		},
		{
			key:  "xiaohongshu",
			name: "小红书",
			sort: 2,
			rules: MarketingPlatformRules{
				TitleMinRunes: 1, TitleMaxRunes: 20, ContentMinRunes: 1, ContentMaxRunes: 1000,
				MaxHashtags: 10, MaxImages: 18, AllowVideo: true, MaxDurationSec: 900, MaxVideoSizeMB: 4096,
				CoverRatios: []string{"3:4"}, AcceptedMimeTypes: imageVideoMimes,
				StyleHint: "自然种草与生活化表达，突出真实细节与场景搭配，标题不超过 20 字，禁外链。",
			},
		},
		{
			key:  "kuaishou",
			name: "快手",
			sort: 3,
			rules: MarketingPlatformRules{
				TitleMinRunes: 0, TitleMaxRunes: 30, ContentMinRunes: 1, ContentMaxRunes: 500,
				MaxHashtags: 5, MaxImages: 31, AllowVideo: true, MaxDurationSec: 1800, MaxVideoSizeMB: 4096,
				CoverRatios: []string{"3:4"}, AcceptedMimeTypes: imageVideoMimes,
				StyleHint: "口语化直白表达，开门见山展示核心卖点与使用过程，描述控制在 500 字以内。",
			},
		},
		{
			key:  "wechat_channels",
			name: "微信视频号",
			sort: 4,
			rules: MarketingPlatformRules{
				TitleMinRunes: 6, TitleMaxRunes: 16, ContentMinRunes: 1, ContentMaxRunes: 1000,
				MaxHashtags: 8, MaxImages: 9, AllowVideo: true, MaxDurationSec: 1800, MaxVideoSizeMB: 4096,
				CoverRatios: []string{"3:4", "4:3"}, AcceptedMimeTypes: videoMimes,
				StyleHint: "温和可信适合熟人社交转发，短标题严格控制在 6-16 字，不放站外引流信息。",
			},
		},
		{
			key:  "bilibili",
			name: "哔哩哔哩",
			sort: 5,
			rules: MarketingPlatformRules{
				TitleMinRunes: 1, TitleMaxRunes: 80, ContentMinRunes: 0, ContentMaxRunes: 2000,
				MaxHashtags: 10, MaxImages: 9, AllowVideo: true, MaxDurationSec: 3600, MaxVideoSizeMB: 8192,
				CoverRatios: []string{"16:9", "4:3"}, AcceptedMimeTypes: videoMimes,
				StyleHint: "强调信息密度、参数拆解或对比看点，标题具体不夸张，简介分段清晰。",
			},
		},
		{
			key:  "weibo",
			name: "微博",
			sort: 6,
			rules: MarketingPlatformRules{
				TitleMinRunes: 0, TitleMaxRunes: 40, ContentMinRunes: 1, ContentMaxRunes: 2000,
				MaxHashtags: 10, MaxImages: 18, AllowVideo: true, MaxDurationSec: 1800, MaxVideoSizeMB: 2048,
				CoverRatios: []string{"16:9", "1:1"}, AcceptedMimeTypes: imageVideoMimes,
				StyleHint: "话题感强、观点清晰，适合双井号话题与互动转发，前两句直入重点。",
			},
		},
		{
			key:  "zhihu",
			name: "知乎",
			sort: 7,
			rules: MarketingPlatformRules{
				TitleMinRunes: 1, TitleMaxRunes: 100, ContentMinRunes: 1, ContentMaxRunes: 10000,
				MaxHashtags: 5, MaxImages: 20, AllowVideo: true, MaxDurationSec: 3600, MaxVideoSizeMB: 4096,
				CoverRatios: []string{"16:9"}, AcceptedMimeTypes: imageVideoMimes,
				StyleHint: "理性客观、结论先行，强调选购依据、使用原理与对比分析。",
			},
		},
		{
			key:  "toutiao",
			name: "今日头条",
			sort: 8,
			rules: MarketingPlatformRules{
				TitleMinRunes: 2, TitleMaxRunes: 30, ContentMinRunes: 1, ContentMaxRunes: 5000,
				MaxHashtags: 5, MaxImages: 20, AllowVideo: true, MaxDurationSec: 1800, MaxVideoSizeMB: 4096,
				CoverRatios: []string{"16:9", "3:2"}, AcceptedMimeTypes: imageVideoMimes,
				StyleHint: "通俗易读、结构明快，标题信息完整并控制在 30 字以内。",
			},
		},
		{
			key:  "wechat_mp",
			name: "微信公众号",
			sort: 9,
			rules: MarketingPlatformRules{
				TitleMinRunes: 1, TitleMaxRunes: 64, ContentMinRunes: 1, ContentMaxRunes: 20000,
				MaxHashtags: 5, MaxImages: 20, AllowVideo: true, MaxDurationSec: 1800, MaxVideoSizeMB: 2048,
				CoverRatios: []string{"2.35:1", "1:1"}, AcceptedMimeTypes: imageVideoMimes,
				StyleHint: "逻辑完整、段落舒朗，兼顾品牌调性与干货价值，结尾自然引导关注或咨询。",
			},
		},
	}

	out := make([]model.MarketingPlatformConfig, 0, len(specs))
	for _, spec := range specs {
		rawRules, _ := json.Marshal(spec.rules)
		out = append(out, model.MarketingPlatformConfig{
			PlatformKey: spec.key,
			Name:        spec.name,
			Enabled:     true,
			SortOrder:   spec.sort,
			RulesJSON:   string(rawRules),
		})
	}
	return out
}

func normalizeMarketingPlatformKey(raw string) string {
	key := strings.ToLower(strings.TrimSpace(raw))
	switch key {
	case "xhs":
		return "xiaohongshu"
	case "channels", "wechat-channels":
		return "wechat_channels"
	case "wechatmp", "mp":
		return "wechat_mp"
	default:
		return key
	}
}

func (s *Service) EnsureMarketingPlatforms() error {
	if s == nil || s.repo == nil {
		return nil
	}
	return s.repo.EnsureMarketingPlatformConfigs(defaultMarketingPlatforms())
}

func (s *Service) ListMarketingPlatforms(enabledOnly bool) ([]model.MarketingPlatformConfig, error) {
	if s == nil || s.repo == nil {
		return nil, BadAuthRequest("营销服务未初始化")
	}
	if err := s.EnsureMarketingPlatforms(); err != nil {
		return nil, err
	}
	return s.repo.ListMarketingPlatformConfigs(enabledOnly)
}

func (s *Service) startMarketingScheduleWorker(ctx context.Context) {
	if s == nil {
		return
	}
	s.initCommerceServices()
	_ = ctx
	s.runWorkerLoop(func(loopCtx context.Context) {
		ticker := time.NewTicker(marketingSchedulePollInterval)
		defer ticker.Stop()
		for {
			if s.commerce.draining.Load() || s.IsDraining() {
				return
			}
			s.runMarketingScheduleTick(loopCtx, time.Now())
			select {
			case <-loopCtx.Done():
				return
			case <-ticker.C:
			}
		}
	})
}

func isMarketingDeviceOnline(device *model.MarketingDevice, now time.Time) bool {
	if device == nil || device.Status != model.MarketingDeviceStatusActive {
		return false
	}
	if device.LastSeenAt == nil || device.LastSeenAt.IsZero() {
		return false
	}
	return !device.LastSeenAt.Before(now.Add(-marketingDeviceOnlineWindow))
}

// runMarketingScheduleTick executes one cycle of the 30-minute offline grace
// period anti-avalanche scheduler:
//   - Step A: due scheduled rows dispatch if device online, else enter waiting_device (grace = scheduled_at + 30m).
//   - Step B: waiting_device rows expire if now > grace_expires_at (never creating a publish_job), else dispatch when device returns online.
//   - Step C: awaiting_user_confirm rows past confirm_expires_at and pending device pairings past expires_at transition to expired.
func (s *Service) runMarketingScheduleTick(ctx context.Context, now time.Time) MarketingScheduleTickStats {
	stats := MarketingScheduleTickStats{}
	if s == nil || s.repo == nil {
		return stats
	}
	if now.IsZero() {
		now = time.Now()
	}

	// Step A: due scheduled items.
	dueSchedules, err := s.repo.ListDuePublishSchedules(now, marketingScheduleScanLimit)
	if err != nil {
		slog.Warn("marketing schedule scan due failed", "error", err)
	} else {
		for _, schedule := range dueSchedules {
			if ctx != nil && ctx.Err() != nil {
				return stats
			}
			device, devErr := s.repo.GetMarketingDevice(schedule.DeviceID)
			if devErr == nil && isMarketingDeviceOnline(device, now) {
				job := newPublishJobFromSchedule(schedule, 1, now)
				dispatched, dispErr := s.repo.DispatchPublishSchedule(
					schedule.ID,
					[]string{model.MarketingScheduleStatusScheduled},
					job,
					"排期到点且目标设备在线，已派发待执行发布任务",
					now,
				)
				if dispErr != nil {
					slog.Warn("marketing schedule dispatch failed", "scheduleId", schedule.ID, "error", dispErr)
					continue
				}
				if dispatched {
					stats.DispatchedFromScheduled++
				}
				continue
			}

			graceExpiresAt := schedule.ScheduledAt.Add(model.DeviceOfflineGracePeriod)
			moved, moveErr := s.repo.TransitionScheduleToWaitingDevice(schedule.ID, graceExpiresAt, marketingWaitingDeviceMessage, now)
			if moveErr != nil {
				slog.Warn("marketing schedule waiting transition failed", "scheduleId", schedule.ID, "error", moveErr)
				continue
			}
			if moved {
				stats.MovedToWaitingDevice++
			}
		}
	}

	// Step B: waiting_device rows — enforce 30-minute grace expiry before dispatching.
	waitingSchedules, err := s.repo.ListWaitingDeviceSchedules(marketingScheduleScanLimit)
	if err != nil {
		slog.Warn("marketing schedule scan waiting failed", "error", err)
	} else {
		for _, schedule := range waitingSchedules {
			if ctx != nil && ctx.Err() != nil {
				return stats
			}
			graceExpiresAt := schedule.ScheduledAt.Add(model.DeviceOfflineGracePeriod)
			if schedule.GraceExpiresAt != nil && !schedule.GraceExpiresAt.IsZero() {
				graceExpiresAt = *schedule.GraceExpiresAt
			}
			if now.After(graceExpiresAt) {
				expired, expErr := s.repo.ExpirePublishSchedule(
					schedule.ID,
					model.MarketingScheduleStatusWaitingDevice,
					marketingOfflineExpiredMessage,
					now,
				)
				if expErr != nil {
					slog.Warn("marketing schedule expire offline failed", "scheduleId", schedule.ID, "error", expErr)
					continue
				}
				if expired {
					stats.ExpiredOffline++
				}
				continue
			}

			device, devErr := s.repo.GetMarketingDevice(schedule.DeviceID)
			if devErr == nil && isMarketingDeviceOnline(device, now) {
				job := newPublishJobFromSchedule(schedule, 1, now)
				dispatched, dispErr := s.repo.DispatchPublishSchedule(
					schedule.ID,
					[]string{model.MarketingScheduleStatusWaitingDevice},
					job,
					"目标设备在 30 分钟离线宽限期内恢复在线，已派发待执行发布任务",
					now,
				)
				if dispErr != nil {
					slog.Warn("marketing schedule wake dispatch failed", "scheduleId", schedule.ID, "error", dispErr)
					continue
				}
				if dispatched {
					stats.DispatchedFromWaiting++
				}
			}
		}
	}

	// Step C: awaiting_user_confirm timeout & expired pairings cleanup.
	expiredConfirms, err := s.repo.ListExpiredConfirmSchedules(now, marketingScheduleScanLimit)
	if err != nil {
		slog.Warn("marketing schedule scan confirm timeout failed", "error", err)
	} else {
		for _, schedule := range expiredConfirms {
			if ctx != nil && ctx.Err() != nil {
				return stats
			}
			expired, expErr := s.repo.ExpirePublishSchedule(
				schedule.ID,
				model.MarketingScheduleStatusAwaitingUserConfirm,
				marketingConfirmExpiredMessage,
				now,
			)
			if expErr != nil {
				slog.Warn("marketing schedule expire confirm failed", "scheduleId", schedule.ID, "error", expErr)
				continue
			}
			if expired {
				stats.ExpiredConfirm++
			}
		}
	}

	expiredPairings, err := s.repo.ExpirePendingMarketingDevicePairings(now)
	if err != nil {
		slog.Warn("marketing pairing expire failed", "error", err)
	} else {
		stats.ExpiredPairings = expiredPairings
	}

	return stats
}

func newPublishJobFromSchedule(schedule model.PublishSchedule, attempt int, now time.Time) *model.PublishJob {
	if attempt <= 0 {
		attempt = 1
	}
	return &model.PublishJob{
		ID:          newID(),
		ScheduleID:  schedule.ID,
		UserID:      schedule.UserID,
		DeviceID:    schedule.DeviceID,
		CampaignID:  schedule.CampaignID,
		PlatformKey: schedule.PlatformKey,
		Status:      model.PublishJobStatusPending,
		Attempt:     attempt,
		PayloadJSON: schedule.PayloadJSON,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
}

func (s *Service) ListMarketingCampaigns(userID, status, queryText string, page, pageSize int) (*MarketingCampaignListResult, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, Unauthorized("请先登录")
	}
	if page <= 0 {
		page = 1
	}
	if pageSize <= 0 || pageSize > 100 {
		pageSize = 20
	}
	items, total, err := s.repo.ListMarketingCampaigns(userID, status, queryText, pageSize, (page-1)*pageSize)
	if err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(items))
	for _, item := range items {
		ids = append(ids, item.ID)
	}
	assets, err := s.repo.ListMarketingAssetsByCampaignIDs(ids)
	if err != nil {
		return nil, err
	}
	drafts, err := s.repo.ListMarketingPlatformDraftsByCampaignIDs(ids)
	if err != nil {
		return nil, err
	}
	assetMap := make(map[string][]model.MarketingAsset, len(ids))
	for _, a := range assets {
		assetMap[a.CampaignID] = append(assetMap[a.CampaignID], a)
	}
	draftMap := make(map[string][]model.MarketingPlatformDraft, len(ids))
	for _, d := range drafts {
		draftMap[d.CampaignID] = append(draftMap[d.CampaignID], d)
	}
	details := make([]MarketingCampaignDetail, 0, len(items))
	for _, item := range items {
		as := assetMap[item.ID]
		if as == nil {
			as = []model.MarketingAsset{}
		}
		ds := draftMap[item.ID]
		if ds == nil {
			ds = []model.MarketingPlatformDraft{}
		}
		details = append(details, MarketingCampaignDetail{
			MarketingCampaign: item,
			Assets:            as,
			Drafts:            ds,
		})
	}
	return &MarketingCampaignListResult{
		Items:    details,
		Total:    total,
		Page:     page,
		PageSize: pageSize,
	}, nil
}

func (s *Service) GetMarketingCampaign(userID, id string) (*MarketingCampaignDetail, error) {
	campaign, err := s.loadOwnedMarketingCampaign(userID, id)
	if err != nil {
		return nil, err
	}
	assets, err := s.repo.ListMarketingAssets(campaign.ID)
	if err != nil {
		return nil, err
	}
	drafts, err := s.repo.ListMarketingPlatformDrafts(campaign.ID)
	if err != nil {
		return nil, err
	}
	if assets == nil {
		assets = []model.MarketingAsset{}
	}
	if drafts == nil {
		drafts = []model.MarketingPlatformDraft{}
	}
	return &MarketingCampaignDetail{
		MarketingCampaign: *campaign,
		Assets:            assets,
		Drafts:            drafts,
	}, nil
}

func (s *Service) loadOwnedMarketingCampaign(userID, id string) (*model.MarketingCampaign, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, Unauthorized("请先登录")
	}
	campaign, err := s.repo.GetMarketingCampaign(strings.TrimSpace(id))
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("营销主题包不存在")
	}
	if err != nil {
		return nil, err
	}
	if campaign.UserID != userID {
		return nil, Forbidden("无权访问该营销主题包")
	}
	return campaign, nil
}

func (s *Service) verifyMarketingResourceOwnership(userID, resourceID string) error {
	rid := strings.TrimSpace(resourceID)
	if rid == "" {
		return nil
	}
	res, err := s.repo.Resource(rid)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return BadAuthRequest("引用的素材资源不存在")
	}
	if err != nil {
		return err
	}
	if res.UserID != userID {
		return Forbidden("无权引用他人的素材资源")
	}
	return nil
}

func normalizeMarketingStatus(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "draft":
		return "draft"
	case "ready":
		return "ready"
	case "archived":
		return "archived"
	default:
		return "draft"
	}
}

func encodeMarketingJSON(obj any, raw string) string {
	if obj != nil {
		if b, err := json.Marshal(obj); err == nil {
			return string(b)
		}
	}
	return strings.TrimSpace(raw)
}

func (s *Service) CreateMarketingCampaign(userID string, input MarketingCampaignInput) (*MarketingCampaignDetail, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, Unauthorized("请先登录")
	}
	title := strings.TrimSpace(input.Title)
	if title == "" {
		return nil, BadAuthRequest("请填写主题包标题")
	}
	campaign := &model.MarketingCampaign{
		ID:             newID(),
		UserID:         userID,
		Title:          truncateRunes(title, 200),
		ProductSummary: strings.TrimSpace(input.ProductSummary),
		SourceJSON:     encodeMarketingJSON(input.Source, input.SourceJSON),
		Status:         normalizeMarketingStatus(input.Status),
	}
	assets, err := s.prepareMarketingAssets(userID, campaign.ID, input.Assets)
	if err != nil {
		return nil, err
	}
	if err := s.repo.CreateMarketingCampaign(campaign); err != nil {
		return nil, err
	}
	if len(assets) > 0 {
		if err := s.repo.ReplaceMarketingAssets(campaign.ID, userID, assets); err != nil {
			return nil, err
		}
	}
	return s.GetMarketingCampaign(userID, campaign.ID)
}

func (s *Service) UpdateMarketingCampaign(userID, id string, input MarketingCampaignInput) (*MarketingCampaignDetail, error) {
	campaign, err := s.loadOwnedMarketingCampaign(userID, id)
	if err != nil {
		return nil, err
	}
	if title := strings.TrimSpace(input.Title); title != "" {
		campaign.Title = truncateRunes(title, 200)
	}
	if strings.TrimSpace(input.ProductSummary) != "" || input.ProductSummary == "" {
		campaign.ProductSummary = strings.TrimSpace(input.ProductSummary)
	}
	if input.Source != nil || strings.TrimSpace(input.SourceJSON) != "" {
		campaign.SourceJSON = encodeMarketingJSON(input.Source, input.SourceJSON)
	}
	if strings.TrimSpace(input.Status) != "" {
		campaign.Status = normalizeMarketingStatus(input.Status)
	}
	if err := s.repo.UpdateMarketingCampaign(campaign); err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("营销主题包不存在")
		}
		return nil, err
	}
	if input.ReplaceAssets != nil && *input.ReplaceAssets || len(input.Assets) > 0 {
		assets, err := s.prepareMarketingAssets(userID, campaign.ID, input.Assets)
		if err != nil {
			return nil, err
		}
		if err := s.repo.ReplaceMarketingAssets(campaign.ID, userID, assets); err != nil {
			return nil, err
		}
	}
	return s.GetMarketingCampaign(userID, campaign.ID)
}

func (s *Service) prepareMarketingAssets(userID, campaignID string, inputs []MarketingAssetInput) ([]model.MarketingAsset, error) {
	if len(inputs) == 0 {
		return nil, nil
	}
	out := make([]model.MarketingAsset, 0, len(inputs))
	for i, a := range inputs {
		rid := strings.TrimSpace(a.ResourceID)
		if rid == "" {
			return nil, BadAuthRequest("素材资源 ID 不能为空")
		}
		if err := s.verifyMarketingResourceOwnership(userID, rid); err != nil {
			return nil, err
		}
		kind := strings.ToLower(strings.TrimSpace(a.Kind))
		if kind == "" {
			kind = "image"
		}
		sortOrder := a.SortOrder
		if sortOrder == 0 {
			sortOrder = i
		}
		out = append(out, model.MarketingAsset{
			ID:           newID(),
			CampaignID:   campaignID,
			UserID:       userID,
			ResourceID:   rid,
			Kind:         kind,
			SortOrder:    sortOrder,
			MetadataJSON: encodeMarketingJSON(a.Metadata, a.MetadataJSON),
		})
	}
	return out, nil
}

func (s *Service) DeleteMarketingCampaign(userID, id string) error {
	if _, err := s.loadOwnedMarketingCampaign(userID, id); err != nil {
		return err
	}
	err := s.repo.DeleteMarketingCampaign(id, userID)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return NotFound("营销主题包不存在")
	}
	return err
}

func (s *Service) UpsertMarketingPlatformDraft(userID, campaignID, platformKey string, input MarketingDraftInput) (*model.MarketingPlatformDraft, error) {
	campaign, err := s.loadOwnedMarketingCampaign(userID, campaignID)
	if err != nil {
		return nil, err
	}
	if err := s.EnsureMarketingPlatforms(); err != nil {
		return nil, err
	}
	key := normalizeMarketingPlatformKey(platformKey)
	if _, err := s.repo.GetMarketingPlatformConfig(key); err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, BadAuthRequest("不支持的发布平台：" + key)
		}
		return nil, err
	}
	if err := s.verifyMarketingResourceOwnership(userID, input.CoverResourceID); err != nil {
		return nil, err
	}
	tags := cleanMarketingTags(input.Tags)
	tagsJSON, _ := json.Marshal(tags)
	extraJSON := encodeMarketingJSON(input.Extra, "")
	draft := &model.MarketingPlatformDraft{
		CampaignID:      campaign.ID,
		PlatformKey:     key,
		UserID:          userID,
		Title:           strings.TrimSpace(input.Title),
		Content:         strings.TrimSpace(input.Content),
		TagsJSON:        string(tagsJSON),
		CoverResourceID: strings.TrimSpace(input.CoverResourceID),
		ExtraJSON:       extraJSON,
	}
	return s.repo.UpsertMarketingPlatformDraft(draft)
}

func cleanMarketingTags(raw []string) []string {
	out := make([]string, 0, len(raw))
	seen := make(map[string]bool, len(raw))
	for _, t := range raw {
		tag := strings.TrimPrefix(strings.TrimSpace(t), "#")
		if tag == "" || seen[tag] {
			continue
		}
		seen[tag] = true
		out = append(out, tag)
	}
	return out
}

// AdaptMarketingCampaign generates differentiated per-platform title/content/tags
// via the configured copy model, reserving credits through commerce billing before
// calling upstream, settling actual token usage (refunding unused difference) on
// success, and issuing a full refund on any failure.
func (s *Service) AdaptMarketingCampaign(ctx context.Context, userID, campaignID string, req MarketingAdaptRequest) (*MarketingAdaptResult, error) {
	campaign, err := s.loadOwnedMarketingCampaign(userID, campaignID)
	if err != nil {
		return nil, err
	}
	if err := s.EnsureMarketingPlatforms(); err != nil {
		return nil, err
	}
	platformConfigs, err := s.resolveMarketingAdaptPlatforms(req.Platforms)
	if err != nil {
		return nil, err
	}

	modelRef := strings.TrimSpace(req.ModelID)
	if modelRef == "" {
		setting, setErr := s.repo.GetMarketingModelSetting(MarketingSettingScopeGlobal)
		if setErr != nil && !errors.Is(setErr, gorm.ErrRecordNotFound) {
			return nil, setErr
		}
		if setting != nil {
			modelRef = strings.TrimSpace(setting.CopyModelID)
		}
	}
	if modelRef == "" {
		return nil, BadAuthRequest("尚未配置营销文案改编模型，请先在后台设置或请求中指定 modelId")
	}

	logicalModelID, channelModelID, err := s.classifyMarketingModelID(modelRef)
	if err != nil {
		return nil, err
	}

	systemPrompt, userPrompt := buildMarketingAdaptPrompts(campaign, platformConfigs)
	quoteParams := map[string]any{
		"prompt":     systemPrompt + "\n" + userPrompt,
		"max_tokens": marketingAdaptMaxOutputTokens,
	}

	quote, err := s.QuoteCommerceAction(CommerceQuoteRequest{
		UserID:         userID,
		Capability:     "text",
		LogicalModelID: logicalModelID,
		ChannelModelID: channelModelID,
		Scene:          "marketing_adapt",
		Units:          1,
		Params:         quoteParams,
	})
	if err != nil {
		return nil, err
	}
	creditsEnabled, err := s.FeatureEnabled(FeatureCredits)
	if err != nil {
		return nil, err
	}
	if creditsEnabled && !quote.Sufficient {
		return nil, NewAppError(http.StatusPaymentRequired, "积分不足，无法完成 AI 多平台改编")
	}

	channelID, modelKey, providerCfg, billingOrder, err := s.prepareMarketingAdaptCall(userID, campaign.ID, logicalModelID, channelModelID, quoteParams, creditsEnabled)
	if err != nil {
		return nil, err
	}
	if billingOrder != nil {
		if err := s.repo.ReserveBillingOrder(billingOrder); err != nil {
			if isInsufficientBalanceError(err) {
				return nil, NewAppError(http.StatusPaymentRequired, "积分不足，无法完成 AI 多平台改编")
			}
			return nil, err
		}
	}

	refundOnError := func(reason string) {
		if billingOrder == nil {
			return
		}
		if refErr := s.taskBilling().RefundBilling(billingOrder.ID, reason); refErr != nil {
			slog.Warn("marketing adapt refund failed", "orderId", billingOrder.ID, "error", refErr)
		}
	}

	providerCfg.SystemPrompt = systemPrompt
	resp, err := invokeMarketingCopyModel(ctx, providerCfg, systemPrompt, userPrompt, marketingAdaptMaxOutputTokens)
	if err != nil {
		refundOnError("AI 多平台改编失败：" + err.Error())
		return nil, NewAppError(http.StatusBadGateway, "AI 多平台改编调用失败，已退回预留积分")
	}

	adaptedMap, err := parseMarketingAdaptedJSON(resp.RawText, platformConfigs)
	if err != nil {
		refundOnError("AI 返回格式解析失败：" + err.Error())
		return nil, NewAppError(http.StatusBadGateway, "AI 返回文案格式无效，已退回预留积分")
	}

	savedDrafts := make([]model.MarketingPlatformDraft, 0, len(platformConfigs))
	for _, cfg := range platformConfigs {
		copyItem := adaptedMap[cfg.PlatformKey]
		tags := cleanMarketingTags(copyItem.Tags)
		tagsJSON, _ := json.Marshal(tags)
		extraJSON, _ := json.Marshal(map[string]any{
			"adaptedByModel": modelKey,
			"adaptedAt":      time.Now().UTC().Format(time.RFC3339),
		})
		draft, saveErr := s.repo.UpsertMarketingPlatformDraft(&model.MarketingPlatformDraft{
			CampaignID:  campaign.ID,
			PlatformKey: cfg.PlatformKey,
			UserID:      userID,
			Title:       strings.TrimSpace(copyItem.Title),
			Content:     strings.TrimSpace(copyItem.Content),
			TagsJSON:    string(tagsJSON),
			ExtraJSON:   string(extraJSON),
		})
		if saveErr != nil {
			refundOnError("保存改编草稿失败：" + saveErr.Error())
			return nil, saveErr
		}
		savedDrafts = append(savedDrafts, *draft)
	}

	result := &MarketingAdaptResult{
		CampaignID:         campaign.ID,
		ModelID:            modelRef,
		QuotedMicrocredits: quote.TotalMicrocredits,
		InputTokens:        resp.InputTokens,
		OutputTokens:       resp.OutputTokens,
		Drafts:             savedDrafts,
	}

	if billingOrder != nil {
		result.BillingOrderID = billingOrder.ID
		usageAvailable := resp.InputTokens > 0 || resp.OutputTokens > 0
		callLog := model.ApiCallLog{
			ID:                newID(),
			UserID:            userID,
			BillingOrderID:    billingOrder.ID,
			ChannelID:         channelID,
			Model:             modelKey,
			Capability:        "text",
			RequestKind:       "create",
			Billable:          true,
			Status:            model.ApiCallStatusSucceeded,
			StatusCode:        http.StatusOK,
			ProviderRequestID: resp.ProviderRequestID,
			InputTokens:       resp.InputTokens,
			OutputTokens:      resp.OutputTokens,
			CachedTokens:      resp.CachedTokens,
			CacheWriteTokens:  resp.CacheWriteTokens,
			UsageAvailable:    usageAvailable,
			CreatedAt:         time.Now(),
		}
		if err := s.LogAPICall(callLog); err != nil {
			slog.Warn("marketing adapt api call log failed", "orderId", billingOrder.ID, "error", err)
		}
		if err := s.taskBilling().SettleBilling(billingOrder.ID, resp.ProviderRequestID); err != nil {
			slog.Warn("marketing adapt billing settle failed", "orderId", billingOrder.ID, "error", err)
			return nil, err
		}
		if settled, getErr := s.repo.BillingOrder(billingOrder.ID); getErr == nil && settled != nil {
			result.ActualMicrocredits = settled.ActualAmountMicrocredits
			result.RefundedMicrocredits = settled.RefundedAmountMicrocredits
		}
	}

	return result, nil
}

func (s *Service) resolveMarketingAdaptPlatforms(keys []string) ([]model.MarketingPlatformConfig, error) {
	if len(keys) == 0 {
		return nil, BadAuthRequest("请至少选择一个目标发布平台")
	}
	seen := make(map[string]bool, len(keys))
	out := make([]model.MarketingPlatformConfig, 0, len(keys))
	for _, raw := range keys {
		key := normalizeMarketingPlatformKey(raw)
		if key == "" || seen[key] {
			continue
		}
		seen[key] = true
		cfg, err := s.repo.GetMarketingPlatformConfig(key)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, BadAuthRequest("不支持的发布平台：" + key)
		}
		if err != nil {
			return nil, err
		}
		out = append(out, *cfg)
	}
	if len(out) == 0 {
		return nil, BadAuthRequest("请至少选择一个目标发布平台")
	}
	return out, nil
}

func (s *Service) classifyMarketingModelID(modelRef string) (logicalModelID, channelModelID string, err error) {
	if lm, lmErr := s.repo.LogicalModel(modelRef); lmErr == nil && lm != nil {
		return lm.ID, "", nil
	}
	if cm, cmErr := s.repo.ChannelModel(modelRef); cmErr == nil && cm != nil {
		if cm.Capability != "" && cm.Capability != "text" {
			return "", "", BadAuthRequest("营销文案改编需要文本能力模型")
		}
		return "", cm.ID, nil
	}
	return "", "", InvalidModelSelection("指定的文案改编模型不存在")
}

func (s *Service) prepareMarketingAdaptCall(
	userID, campaignID, logicalModelID, channelModelID string,
	quoteParams map[string]any,
	creditsEnabled bool,
) (string, string, providerConfig, *model.BillingOrder, error) {
	input, err := normalizeTaskInput(quoteParams)
	if err != nil {
		return "", "", providerConfig{}, nil, err
	}
	input["mode"] = "text"
	config, _ := input["config"].(map[string]any)
	if config == nil {
		config = map[string]any{}
	}
	var channelID, modelKey string
	if logicalModelID == "" && channelModelID != "" {
		cm, cmErr := s.repo.ChannelModel(channelModelID)
		if cmErr != nil {
			return "", "", providerConfig{}, nil, InvalidModelSelection("指定的渠道模型不存在")
		}
		channelID = cm.ChannelID
		modelKey = cm.ModelKey
		config["channelId"] = channelID
		config["model"] = modelKey
		input["config"] = config
	}
	routed, resolvedInput, err := s.resolveTaskModelSelection(userID, input, logicalModelID, "canvas_text", "marketing_adapt", logicalModelID != "")
	if err != nil {
		return "", "", providerConfig{}, nil, err
	}
	if routed != nil {
		channelID = routed.ChannelModel.ChannelID
		modelKey = routed.ChannelModel.ModelKey
	}
	providerCfg, err := s.resolveProviderConfig(providerConfig{ChannelID: channelID, Model: modelKey}, nil)
	if err != nil {
		slog.Warn("marketing resolve provider config failed", "channelId", channelID, "model", modelKey, "error", err)
		return "", "", providerConfig{}, nil, NewAppError(http.StatusBadGateway, "文案改编模型渠道不可用")
	}
	if !creditsEnabled {
		return channelID, modelKey, providerCfg, nil, nil
	}

	var order *model.BillingOrder
	idempotencyKey := "marketing-adapt:" + campaignID + ":" + newID()
	if routed != nil && routed.LogicalModel.ID != "" && routed.LogicalModel.PricePolicy == "unified" {
		task := &model.Task{
			ID:                     "",
			UserID:                 userID,
			Type:                   "canvas_text",
			Operation:              "marketing_adapt",
			LogicalModelID:         routed.LogicalModel.ID,
			LogicalModelRevisionID: routed.Revision.ID,
			RouteID:                routed.Route.ID,
			ChannelModelID:         routed.ChannelModel.ID,
			Model:                  routed.LogicalModel.Code,
			Provider:               "managed",
		}
		order, err = s.newLogicalModelBillingOrder(userID, task, resolvedInput)
		if order != nil {
			order.IdempotencyKey = idempotencyKey
		}
	} else {
		tokenEstimate := estimateTaskBillingTokens(resolvedInput, "text")
		order, err = s.newBillingOrderWithPriceTier(userID, "", idempotencyKey, channelID, modelKey, "text", "marketing_adapt", 1, tokenEstimate, "")
	}
	if err != nil {
		return "", "", providerConfig{}, nil, err
	}
	return channelID, modelKey, providerCfg, order, nil
}

func buildMarketingAdaptPrompts(campaign *model.MarketingCampaign, platforms []model.MarketingPlatformConfig) (string, string) {
	systemPrompt := "你是专业的多平台内容营销编辑。请严格按每个平台的规则输出差异化标题、正文和话题标签。" +
		"只输出 JSON 对象，格式为 {\"drafts\":{\"<platformKey>\":{\"title\":\"...\",\"content\":\"...\",\"tags\":[\"...\"]}}}，不要输出额外解释。"

	var b strings.Builder
	fmt.Fprintf(&b, "主题包标题：%s\n", campaign.Title)
	if strings.TrimSpace(campaign.ProductSummary) != "" {
		fmt.Fprintf(&b, "产品/内容摘要：%s\n", campaign.ProductSummary)
	}
	if strings.TrimSpace(campaign.SourceJSON) != "" {
		fmt.Fprintf(&b, "参考素材上下文：%s\n", truncateRunes(campaign.SourceJSON, 1500))
	}
	b.WriteString("\n目标平台规则：\n")
	for _, p := range platforms {
		var rules MarketingPlatformRules
		_ = json.Unmarshal([]byte(p.RulesJSON), &rules)
		fmt.Fprintf(&b, "- %s (%s): 标题 %d-%d 字，正文 %d-%d 字，最多 %d 个标签",
			p.Name, p.PlatformKey, rules.TitleMinRunes, rules.TitleMaxRunes, rules.ContentMinRunes, rules.ContentMaxRunes, rules.MaxHashtags)
		if rules.StyleHint != "" {
			fmt.Fprintf(&b, "；风格要求：%s", rules.StyleHint)
		}
		b.WriteString("\n")
	}
	return systemPrompt, b.String()
}

func invokeMarketingCopyModel(ctx context.Context, cfg providerConfig, systemPrompt, userPrompt string, maxTokens int) (marketingCopyModelResponse, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	var payload map[string]any
	switch cfg.InterfaceType {
	case string(model.ChannelInterfaceClaudeAPI):
		body := map[string]any{
			"model":      cfg.Model,
			"max_tokens": maxTokens,
			"system":     systemPrompt,
			"messages":   []map[string]any{{"role": "user", "content": userPrompt}},
		}
		if err := postJSON(ctx, cfg, "/messages", body, &payload); err != nil {
			return marketingCopyModelResponse{}, err
		}
		rawText := extractTextPayload(payload, "claude-api")
		if strings.TrimSpace(rawText) == "" {
			return marketingCopyModelResponse{}, errors.New("文案模型未返回内容")
		}
		inTok, outTok, cachedTok, cacheWriteTok := extractMarketingUsage(payload)
		return marketingCopyModelResponse{
			RawText:           rawText,
			ProviderRequestID: stringField(payload, "id"),
			InputTokens:       inTok,
			OutputTokens:      outTok,
			CachedTokens:      cachedTok,
			CacheWriteTokens:  cacheWriteTok,
		}, nil
	case "openai-response":
		body := map[string]any{
			"model":             cfg.Model,
			"instructions":      systemPrompt,
			"input":             userPrompt,
			"max_output_tokens": maxTokens,
		}
		if err := postJSON(ctx, cfg, "/responses", body, &payload); err != nil {
			return marketingCopyModelResponse{}, err
		}
		rawText := extractTextPayload(payload, "responses")
		if strings.TrimSpace(rawText) == "" {
			return marketingCopyModelResponse{}, errors.New("文案模型未返回内容")
		}
		inTok, outTok, cachedTok, cacheWriteTok := extractMarketingUsage(payload)
		return marketingCopyModelResponse{
			RawText:           rawText,
			ProviderRequestID: stringField(payload, "id"),
			InputTokens:       inTok,
			OutputTokens:      outTok,
			CachedTokens:      cachedTok,
			CacheWriteTokens:  cacheWriteTok,
		}, nil
	default:
		body := map[string]any{
			"model":      cfg.Model,
			"max_tokens": maxTokens,
			"messages": []map[string]any{
				{"role": "system", "content": systemPrompt},
				{"role": "user", "content": userPrompt},
			},
			"response_format": map[string]string{"type": "json_object"},
		}
		if err := postJSON(ctx, cfg, "/chat/completions", body, &payload); err != nil {
			return marketingCopyModelResponse{}, err
		}
		rawText := extractTextPayload(payload, "chat-completion")
		if strings.TrimSpace(rawText) == "" {
			return marketingCopyModelResponse{}, errors.New("文案模型未返回内容")
		}
		inTok, outTok, cachedTok, cacheWriteTok := extractMarketingUsage(payload)
		return marketingCopyModelResponse{
			RawText:           rawText,
			ProviderRequestID: stringField(payload, "id"),
			InputTokens:       inTok,
			OutputTokens:      outTok,
			CachedTokens:      cachedTok,
			CacheWriteTokens:  cacheWriteTok,
		}, nil
	}
}

func extractMarketingUsage(payload map[string]any) (input, output, cached, cacheWrite int64) {
	usage, ok := payload["usage"].(map[string]any)
	if !ok || usage == nil {
		return 0, 0, 0, 0
	}
	readInt := func(m map[string]any, keys ...string) int64 {
		for _, k := range keys {
			if raw, exists := m[k]; exists && raw != nil {
				switch v := raw.(type) {
				case float64:
					return int64(v)
				case int64:
					return v
				case int:
					return int64(v)
				case string:
					if parsed, err := strconv.ParseInt(strings.TrimSpace(v), 10, 64); err == nil {
						return parsed
					}
				}
			}
		}
		return 0
	}
	input = readInt(usage, "prompt_tokens", "input_tokens")
	output = readInt(usage, "completion_tokens", "output_tokens")
	cached = readInt(usage, "cache_read_input_tokens", "cached_tokens")
	cacheWrite = readInt(usage, "cache_creation_input_tokens", "cache_write_tokens")
	if details, ok := usage["prompt_tokens_details"].(map[string]any); ok && cached == 0 {
		cached = readInt(details, "cached_tokens")
	}
	if details, ok := usage["input_tokens_details"].(map[string]any); ok && cached == 0 {
		cached = readInt(details, "cached_tokens")
	}
	return input, output, cached, cacheWrite
}

func parseMarketingAdaptedJSON(raw string, platforms []model.MarketingPlatformConfig) (map[string]marketingAdaptedCopy, error) {
	cleaned := strings.TrimSpace(raw)
	if strings.HasPrefix(cleaned, "```") {
		if idx := strings.Index(cleaned, "\n"); idx >= 0 {
			cleaned = cleaned[idx+1:]
		}
		cleaned = strings.TrimSuffix(strings.TrimSpace(cleaned), "```")
		cleaned = strings.TrimSpace(cleaned)
	}
	var wrapped struct {
		Drafts map[string]marketingAdaptedCopy `json:"drafts"`
	}
	if err := json.Unmarshal([]byte(cleaned), &wrapped); err == nil && len(wrapped.Drafts) > 0 {
		return normalizeAdaptedCopyMap(wrapped.Drafts, platforms)
	}
	var flat map[string]marketingAdaptedCopy
	if err := json.Unmarshal([]byte(cleaned), &flat); err != nil {
		return nil, err
	}
	return normalizeAdaptedCopyMap(flat, platforms)
}

func normalizeAdaptedCopyMap(src map[string]marketingAdaptedCopy, platforms []model.MarketingPlatformConfig) (map[string]marketingAdaptedCopy, error) {
	out := make(map[string]marketingAdaptedCopy, len(platforms))
	for k, v := range src {
		out[normalizeMarketingPlatformKey(k)] = v
	}
	for _, p := range platforms {
		item, ok := out[p.PlatformKey]
		if !ok || (strings.TrimSpace(item.Title) == "" && strings.TrimSpace(item.Content) == "") {
			return nil, fmt.Errorf("缺少平台 %s 的改编内容", p.PlatformKey)
		}
	}
	return out, nil
}

func (s *Service) ListMarketingDevices(userID string) ([]model.MarketingDevice, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, Unauthorized("请先登录")
	}
	items, err := s.repo.ListMarketingDevicesByUser(userID)
	if err != nil {
		return nil, err
	}
	if items == nil {
		items = []model.MarketingDevice{}
	}
	return items, nil
}

func (s *Service) DeleteMarketingDevice(userID, deviceID string) error {
	if strings.TrimSpace(userID) == "" {
		return Unauthorized("请先登录")
	}
	device, err := s.repo.GetMarketingDevice(strings.TrimSpace(deviceID))
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return NotFound("目标设备不存在")
	}
	if err != nil {
		return err
	}
	if device.UserID != userID {
		return Forbidden("无权解绑他人的设备")
	}
	_, err = s.repo.RevokeMarketingDevice(device.ID, time.Now())
	return err
}

func (s *Service) validateActiveOwnedDevice(userID, deviceID string) (*model.MarketingDevice, error) {
	id := strings.TrimSpace(deviceID)
	if id == "" {
		return nil, BadAuthRequest("必须指定发布目标设备 deviceId")
	}
	device, err := s.repo.GetMarketingDevice(id)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, BadAuthRequest("指定的目标设备不存在")
	}
	if err != nil {
		return nil, err
	}
	if device.UserID != userID {
		return nil, Forbidden("无权使用他人的发布设备")
	}
	if device.Status != model.MarketingDeviceStatusActive {
		return nil, BadAuthRequest("目标设备已吊销或不可用，请重新绑定")
	}
	return device, nil
}

func (s *Service) ListPublishSchedules(userID, status, platformKey string, from, to *time.Time, page, pageSize int) (*PublishScheduleListResult, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, Unauthorized("请先登录")
	}
	if page <= 0 {
		page = 1
	}
	if pageSize <= 0 || pageSize > 200 {
		pageSize = 50
	}
	pk := ""
	if strings.TrimSpace(platformKey) != "" {
		pk = normalizeMarketingPlatformKey(platformKey)
	}
	items, total, err := s.repo.ListPublishSchedules(userID, status, pk, from, to, pageSize, (page-1)*pageSize)
	if err != nil {
		return nil, err
	}
	if items == nil {
		items = []model.PublishSchedule{}
	}
	return &PublishScheduleListResult{
		Items:    items,
		Total:    total,
		Page:     page,
		PageSize: pageSize,
	}, nil
}

func (s *Service) loadOwnedPublishSchedule(userID, scheduleID string) (*model.PublishSchedule, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, Unauthorized("请先登录")
	}
	schedule, err := s.repo.GetPublishSchedule(strings.TrimSpace(scheduleID))
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("发布排期不存在")
	}
	if err != nil {
		return nil, err
	}
	if schedule.UserID != userID {
		return nil, Forbidden("无权访问该发布排期")
	}
	return schedule, nil
}

func (s *Service) GetPublishSchedule(userID, id string) (*model.PublishSchedule, error) {
	return s.loadOwnedPublishSchedule(userID, id)
}

func (s *Service) CreatePublishSchedule(userID string, input PublishScheduleCreateInput) (*model.PublishSchedule, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, Unauthorized("请先登录")
	}
	device, err := s.validateActiveOwnedDevice(userID, input.DeviceID)
	if err != nil {
		return nil, err
	}
	campaign, err := s.loadOwnedMarketingCampaign(userID, input.CampaignID)
	if err != nil {
		return nil, err
	}
	if err := s.EnsureMarketingPlatforms(); err != nil {
		return nil, err
	}
	platformKey := normalizeMarketingPlatformKey(input.PlatformKey)
	if _, err := s.repo.GetMarketingPlatformConfig(platformKey); err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, BadAuthRequest("不支持的发布平台：" + platformKey)
		}
		return nil, err
	}
	if input.ScheduledAt.IsZero() {
		return nil, BadAuthRequest("请指定计划发布时间 scheduledAt")
	}

	var draft *model.MarketingPlatformDraft
	if did := strings.TrimSpace(input.DraftID); did != "" {
		found, findErr := s.repo.GetMarketingPlatformDraftByID(did)
		if errors.Is(findErr, gorm.ErrRecordNotFound) {
			return nil, BadAuthRequest("指定的平台草稿不存在")
		}
		if findErr != nil {
			return nil, findErr
		}
		if found.UserID != userID || found.CampaignID != campaign.ID {
			return nil, Forbidden("无权使用该平台草稿")
		}
		draft = found
	} else {
		found, findErr := s.repo.GetMarketingPlatformDraft(campaign.ID, platformKey)
		if findErr == nil {
			draft = found
		}
	}

	status := model.MarketingScheduleStatusScheduled
	if strings.EqualFold(strings.TrimSpace(input.Status), model.MarketingScheduleStatusDraft) {
		status = model.MarketingScheduleStatusDraft
	}

	payloadJSON := encodeMarketingJSON(input.Payload, "")
	if payloadJSON == "" && draft != nil {
		var tags []string
		_ = json.Unmarshal([]byte(draft.TagsJSON), &tags)
		snap := map[string]any{
			"campaignId":      campaign.ID,
			"draftId":         draft.ID,
			"draftVersion":    draft.Version,
			"platformKey":     platformKey,
			"title":           draft.Title,
			"content":         draft.Content,
			"tags":            tags,
			"coverResourceId": draft.CoverResourceID,
		}
		payloadJSON = encodeMarketingJSON(snap, "")
	}

	draftID := ""
	if draft != nil {
		draftID = draft.ID
	}
	schedule := &model.PublishSchedule{
		ID:          newID(),
		UserID:      userID,
		CampaignID:  campaign.ID,
		DraftID:     draftID,
		PlatformKey: platformKey,
		DeviceID:    device.ID,
		Status:      status,
		ScheduledAt: input.ScheduledAt,
		PayloadJSON: payloadJSON,
	}
	if err := s.repo.CreatePublishSchedule(schedule); err != nil {
		return nil, err
	}
	return schedule, nil
}

func (s *Service) UpdatePublishSchedule(userID, id string, input PublishScheduleUpdateInput) (*model.PublishSchedule, error) {
	schedule, err := s.loadOwnedPublishSchedule(userID, id)
	if err != nil {
		return nil, err
	}
	switch schedule.Status {
	case model.MarketingScheduleStatusPublished, model.MarketingScheduleStatusExpired, model.MarketingScheduleStatusCanceled:
		return nil, NewAppError(http.StatusConflict, "当前排期已处于终态，不可直接修改")
	}
	if input.DeviceID != nil {
		device, devErr := s.validateActiveOwnedDevice(userID, *input.DeviceID)
		if devErr != nil {
			return nil, devErr
		}
		schedule.DeviceID = device.ID
	}
	if input.PlatformKey != nil {
		pk := normalizeMarketingPlatformKey(*input.PlatformKey)
		if _, err := s.repo.GetMarketingPlatformConfig(pk); err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return nil, BadAuthRequest("不支持的发布平台：" + pk)
			}
			return nil, err
		}
		schedule.PlatformKey = pk
	}
	if input.DraftID != nil {
		did := strings.TrimSpace(*input.DraftID)
		if did != "" {
			found, findErr := s.repo.GetMarketingPlatformDraftByID(did)
			if errors.Is(findErr, gorm.ErrRecordNotFound) {
				return nil, BadAuthRequest("指定的平台草稿不存在")
			}
			if findErr != nil {
				return nil, findErr
			}
			if found.UserID != userID || found.CampaignID != schedule.CampaignID {
				return nil, Forbidden("无权使用该平台草稿")
			}
		}
		schedule.DraftID = did
	}
	if input.ScheduledAt != nil && !input.ScheduledAt.IsZero() {
		schedule.ScheduledAt = *input.ScheduledAt
		schedule.GraceExpiresAt = nil
		schedule.ErrorMessage = ""
		if schedule.Status == model.MarketingScheduleStatusWaitingDevice {
			schedule.Status = model.MarketingScheduleStatusScheduled
		}
	}
	if input.Status != nil {
		next := strings.ToLower(strings.TrimSpace(*input.Status))
		switch next {
		case model.MarketingScheduleStatusDraft, model.MarketingScheduleStatusScheduled, model.MarketingScheduleStatusCanceled:
			schedule.Status = next
		default:
			return nil, BadAuthRequest("不支持直接切换排期状态为：" + next)
		}
	}
	if input.Payload != nil {
		schedule.PayloadJSON = encodeMarketingJSON(input.Payload, "")
	}
	if err := s.repo.UpdatePublishSchedule(schedule); err != nil {
		return nil, err
	}
	return schedule, nil
}

func (s *Service) DeletePublishSchedule(userID, id string) error {
	if _, err := s.loadOwnedPublishSchedule(userID, id); err != nil {
		return err
	}
	return s.repo.DeletePublishSchedule(id, userID)
}

func (s *Service) ListPublishScheduleJobs(userID, scheduleID string) (*PublishScheduleJobsResult, error) {
	schedule, err := s.loadOwnedPublishSchedule(userID, scheduleID)
	if err != nil {
		return nil, err
	}
	jobs, err := s.repo.ListPublishJobsBySchedule(schedule.ID)
	if err != nil {
		return nil, err
	}
	logs, err := s.repo.ListPublishJobLogsBySchedule(schedule.ID)
	if err != nil {
		return nil, err
	}
	if jobs == nil {
		jobs = []model.PublishJob{}
	}
	if logs == nil {
		logs = []model.PublishJobLog{}
	}
	return &PublishScheduleJobsResult{
		Schedule: *schedule,
		Jobs:     jobs,
		Logs:     logs,
	}, nil
}

func (s *Service) RetryPublishJob(userID, jobID string, input PublishJobRetryInput) (*PublishJobRetryResult, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, Unauthorized("请先登录")
	}
	prevJob, err := s.repo.GetPublishJob(strings.TrimSpace(jobID))
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("发布任务不存在")
	}
	if err != nil {
		return nil, err
	}
	if prevJob.UserID != userID {
		return nil, Forbidden("无权重试他人的发布任务")
	}
	schedule, err := s.loadOwnedPublishSchedule(userID, prevJob.ScheduleID)
	if err != nil {
		return nil, err
	}
	device, err := s.validateActiveOwnedDevice(userID, schedule.DeviceID)
	if err != nil {
		return nil, err
	}
	now := time.Now()
	if input.ScheduledAt != nil && input.ScheduledAt.After(now) {
		schedule.ScheduledAt = *input.ScheduledAt
		schedule.Status = model.MarketingScheduleStatusScheduled
		schedule.GraceExpiresAt = nil
		schedule.ConfirmExpiresAt = nil
		schedule.ErrorMessage = ""
		if err := s.repo.UpdatePublishSchedule(schedule); err != nil {
			return nil, err
		}
		return &PublishJobRetryResult{
			Schedule: *schedule,
			Mode:     model.MarketingScheduleStatusScheduled,
		}, nil
	}

	maxAttempt, err := s.repo.MaxPublishJobAttempt(schedule.ID)
	if err != nil {
		return nil, err
	}
	if isMarketingDeviceOnline(device, now) {
		newJob := newPublishJobFromSchedule(*schedule, maxAttempt+1, now)
		if err := s.repo.CreatePublishJob(newJob); err != nil {
			return nil, err
		}
		schedule.Status = model.MarketingScheduleStatusDispatched
		schedule.GraceExpiresAt = nil
		schedule.ConfirmExpiresAt = nil
		schedule.ErrorMessage = ""
		if err := s.repo.UpdatePublishSchedule(schedule); err != nil {
			return nil, err
		}
		_ = s.repo.AppendPublishJobLog(&model.PublishJobLog{
			ID:         newID(),
			JobID:      newJob.ID,
			ScheduleID: schedule.ID,
			Level:      "info",
			Step:       "retry_dispatch",
			Message:    "用户发起重试且目标设备在线，已重新派发任务",
			CreatedAt:  now,
		})
		return &PublishJobRetryResult{
			Schedule: *schedule,
			Job:      newJob,
			Mode:     model.MarketingScheduleStatusDispatched,
		}, nil
	}

	grace := now.Add(model.DeviceOfflineGracePeriod)
	schedule.ScheduledAt = now
	schedule.Status = model.MarketingScheduleStatusWaitingDevice
	schedule.GraceExpiresAt = &grace
	schedule.ConfirmExpiresAt = nil
	schedule.ErrorMessage = marketingWaitingDeviceMessage
	if err := s.repo.UpdatePublishSchedule(schedule); err != nil {
		return nil, err
	}
	_ = s.repo.AppendPublishJobLog(&model.PublishJobLog{
		ID:         newID(),
		JobID:      "",
		ScheduleID: schedule.ID,
		Level:      "warn",
		Step:       "retry_waiting_device",
		Message:    marketingWaitingDeviceMessage,
		CreatedAt:  now,
	})
	return &PublishJobRetryResult{
		Schedule: *schedule,
		Mode:     model.MarketingScheduleStatusWaitingDevice,
	}, nil
}

func (s *Service) AdminGetMarketingSettings(actor *model.User) (*AdminMarketingSettingsView, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	if err := s.EnsureMarketingPlatforms(); err != nil {
		return nil, err
	}
	setting, err := s.repo.GetMarketingModelSetting(MarketingSettingScopeGlobal)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		setting = &model.MarketingModelSetting{Scope: MarketingSettingScopeGlobal}
	} else if err != nil {
		return nil, err
	}
	platforms, err := s.repo.ListMarketingPlatformConfigs(false)
	if err != nil {
		return nil, err
	}
	return &AdminMarketingSettingsView{
		Setting:   *setting,
		Platforms: platforms,
	}, nil
}

func (s *Service) AdminUpdateMarketingSettings(actor *model.User, input AdminMarketingSettingsInput) (*AdminMarketingSettingsView, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	if err := s.EnsureMarketingPlatforms(); err != nil {
		return nil, err
	}
	setting := &model.MarketingModelSetting{
		Scope:        MarketingSettingScopeGlobal,
		CopyModelID:  strings.TrimSpace(input.CopyModelID),
		CoverModelID: strings.TrimSpace(input.CoverModelID),
		ConfigJSON:   strings.TrimSpace(input.ConfigJSON),
		UpdatedBy:    actor.ID,
	}
	if err := s.repo.UpsertMarketingModelSetting(setting); err != nil {
		return nil, err
	}
	for _, patch := range input.Platforms {
		key := normalizeMarketingPlatformKey(patch.PlatformKey)
		if key == "" {
			continue
		}
		existing, err := s.repo.GetMarketingPlatformConfig(key)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, BadAuthRequest("未知的平台标识：" + key)
		}
		if err != nil {
			return nil, err
		}
		if patch.Name != nil && strings.TrimSpace(*patch.Name) != "" {
			existing.Name = strings.TrimSpace(*patch.Name)
		}
		if patch.Enabled != nil {
			existing.Enabled = *patch.Enabled
		}
		if patch.SortOrder != nil {
			existing.SortOrder = *patch.SortOrder
		}
		if patch.Rules != nil {
			raw, _ := json.Marshal(patch.Rules)
			existing.RulesJSON = string(raw)
		}
		if err := s.repo.UpsertMarketingPlatformConfig(existing); err != nil {
			return nil, err
		}
	}
	return s.AdminGetMarketingSettings(actor)
}

func (s *Service) AdminListMarketingDevices(actor *model.User, status, queryText string, page, pageSize int) (*AdminMarketingDeviceListResult, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	if page <= 0 {
		page = 1
	}
	if pageSize <= 0 || pageSize > 100 {
		pageSize = 20
	}
	items, total, err := s.repo.ListMarketingDevicesAdmin(status, queryText, pageSize, (page-1)*pageSize)
	if err != nil {
		return nil, err
	}
	if items == nil {
		items = []model.MarketingDevice{}
	}
	return &AdminMarketingDeviceListResult{
		Items:    items,
		Total:    total,
		Page:     page,
		PageSize: pageSize,
	}, nil
}

func (s *Service) AdminDeleteMarketingDevice(actor *model.User, deviceID string) error {
	if err := s.RequireAdmin(actor); err != nil {
		return err
	}
	_, err := s.repo.RevokeMarketingDevice(strings.TrimSpace(deviceID), time.Now())
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return NotFound("目标设备不存在")
	}
	return err
}
