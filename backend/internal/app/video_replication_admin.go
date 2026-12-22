package app

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

const (
	commerceVideoAgentSettingsKey      = "commerce_video_agent_settings"
	commerceVideoKnowledgeOverridesKey = "commerce_video_knowledge_overrides"
	videoAgentBillingNote              = "账单核对统一复用管理员人工核对接口（svc.ResolveBillingOrder），不另建重复核对逻辑。"
)

//go:embed video_replication_knowledge/*.md
var embeddedVideoReplicationKnowledge embed.FS

// VideoAgentSettings stores admin-configurable defaults for the video replication subsystem.
type VideoAgentSettings struct {
	AnalysisFeeMicrocredits int64    `json:"analysisFeeMicrocredits"`
	DefaultVideoModelID     string   `json:"defaultVideoModelId,omitempty"`
	DefaultVoiceID          string   `json:"defaultVoiceId,omitempty"`
	MaxDurationSec          int      `json:"maxDurationSec"`
	MaxSegments             int      `json:"maxSegments"`
	ComparisonLayout        string   `json:"comparisonLayout"`
	AnalysisSystemPrompt    string   `json:"analysisSystemPrompt,omitempty"`
	EnabledModels           []string `json:"enabledModels,omitempty"`
	UpdatedAt               string   `json:"updatedAt,omitempty"`
	UpdatedBy               string   `json:"updatedBy,omitempty"`
}

// VideoKnowledgeItem represents a model-specific prompt knowledge file with optional admin override.
type VideoKnowledgeItem struct {
	ID            string `json:"id"`
	Filename      string `json:"filename"`
	Title         string `json:"title"`
	BuiltinText   string `json:"builtinContent"`
	OverrideText  string `json:"overrideContent,omitempty"`
	EffectiveText string `json:"effectiveContent"`
	Enabled       bool   `json:"enabled"`
	Overridden    bool   `json:"overridden"`
	UpdatedAt     string `json:"updatedAt,omitempty"`
	UpdatedBy     string `json:"updatedBy,omitempty"`
}

// VideoKnowledgeOverride stores a single admin patch in system_settings.
type VideoKnowledgeOverride struct {
	Content   string `json:"content,omitempty"`
	Enabled   *bool  `json:"enabled,omitempty"`
	UpdatedAt string `json:"updatedAt,omitempty"`
	UpdatedBy string `json:"updatedBy,omitempty"`
}

// VideoKnowledgePatchInput is the payload for PATCH /api/admin/video-agent/knowledge.
type VideoKnowledgePatchInput struct {
	ID      string  `json:"id"`
	Content *string `json:"content,omitempty"`
	Enabled *bool   `json:"enabled,omitempty"`
	Reset   bool    `json:"reset,omitempty"`
}

// VideoAgentOverview is returned by GET /api/admin/video-agent/overview.
type VideoAgentOverview struct {
	EnvHealth             CommerceEnvHealth                         `json:"envHealth"`
	Counts                repository.VideoReplicationOverviewCounts `json:"counts"`
	Settings              VideoAgentSettings                        `json:"settings"`
	KnowledgeCount        int                                       `json:"knowledgeCount"`
	BillingReconcileNote  string                                    `json:"billingReconcileNote"`
	BillingReconcileRoute string                                    `json:"billingReconcileRoute"`
}

// VideoAgentTasksResult is returned by GET /api/admin/video-agent/tasks.
type VideoAgentTasksResult struct {
	Runs          []model.VideoReplicationRun      `json:"runs"`
	RunsTotal     int64                            `json:"runsTotal"`
	Analyses      []model.VideoReplicationAnalysis `json:"analyses"`
	AnalysesTotal int64                            `json:"analysesTotal"`
}

func defaultVideoAgentSettings() VideoAgentSettings {
	return VideoAgentSettings{
		AnalysisFeeMicrocredits: 0,
		MaxDurationSec:          int(VideoReplicationMaxDurationMs / 1000),
		MaxSegments:             VideoReplicationMaxSegments,
		ComparisonLayout:        "side_by_side",
	}
}

func (s *Service) loadVideoAgentSettings() VideoAgentSettings {
	cfg := defaultVideoAgentSettings()
	if s == nil || s.repo == nil {
		return cfg
	}
	row, err := s.repo.SystemSettingOptional(commerceVideoAgentSettingsKey)
	if err != nil || row == nil || strings.TrimSpace(row.ValueJSON) == "" {
		return cfg
	}
	var saved VideoAgentSettings
	if err := json.Unmarshal([]byte(row.ValueJSON), &saved); err != nil {
		return cfg
	}
	if saved.AnalysisFeeMicrocredits < 0 {
		saved.AnalysisFeeMicrocredits = 0
	}
	cfg.AnalysisFeeMicrocredits = saved.AnalysisFeeMicrocredits
	cfg.DefaultVideoModelID = strings.TrimSpace(saved.DefaultVideoModelID)
	cfg.DefaultVoiceID = strings.TrimSpace(saved.DefaultVoiceID)
	if saved.MaxDurationSec > 0 && saved.MaxDurationSec <= int(VideoReplicationMaxDurationMs/1000) {
		cfg.MaxDurationSec = saved.MaxDurationSec
	}
	if saved.MaxSegments > 0 && saved.MaxSegments <= VideoReplicationMaxSegments {
		cfg.MaxSegments = saved.MaxSegments
	}
	if saved.ComparisonLayout == "side_by_side" || saved.ComparisonLayout == "top_bottom" {
		cfg.ComparisonLayout = saved.ComparisonLayout
	}
	cfg.AnalysisSystemPrompt = saved.AnalysisSystemPrompt
	cfg.EnabledModels = saved.EnabledModels
	cfg.UpdatedAt = saved.UpdatedAt
	cfg.UpdatedBy = saved.UpdatedBy
	return cfg
}

func (s *Service) loadVideoKnowledgeOverrides() map[string]VideoKnowledgeOverride {
	overrides := make(map[string]VideoKnowledgeOverride)
	if s == nil || s.repo == nil {
		return overrides
	}
	row, err := s.repo.SystemSettingOptional(commerceVideoKnowledgeOverridesKey)
	if err != nil || row == nil || strings.TrimSpace(row.ValueJSON) == "" {
		return overrides
	}
	_ = json.Unmarshal([]byte(row.ValueJSON), &overrides)
	return overrides
}

func loadBuiltinVideoKnowledge() ([]VideoKnowledgeItem, error) {
	entries, err := fs.ReadDir(embeddedVideoReplicationKnowledge, "video_replication_knowledge")
	if err != nil {
		return nil, err
	}
	items := make([]VideoKnowledgeItem, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".md") {
			continue
		}
		name := entry.Name()
		raw, readErr := embeddedVideoReplicationKnowledge.ReadFile("video_replication_knowledge/" + name)
		if readErr != nil {
			continue
		}
		text := string(raw)
		id := strings.TrimSuffix(name, ".md")
		title := id
		for _, line := range strings.Split(text, "\n") {
			trimmed := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), "#"))
			if trimmed != "" {
				title = trimmed
				break
			}
		}
		items = append(items, VideoKnowledgeItem{
			ID:            id,
			Filename:      name,
			Title:         title,
			BuiltinText:   text,
			EffectiveText: text,
			Enabled:       true,
		})
	}
	sort.Slice(items, func(i, j int) bool {
		return items[i].ID < items[j].ID
	})
	return items, nil
}

func (s *Service) effectiveVideoKnowledgeText(modelID string) string {
	items, err := loadBuiltinVideoKnowledge()
	if err != nil || len(items) == 0 {
		return ""
	}
	overrides := s.loadVideoKnowledgeOverrides()
	target := strings.ToLower(strings.TrimSpace(modelID))
	for _, item := range items {
		if target == "" || strings.Contains(target, strings.ToLower(item.ID)) {
			if ov, ok := overrides[item.ID]; ok {
				if ov.Enabled != nil && !*ov.Enabled {
					continue
				}
				if strings.TrimSpace(ov.Content) != "" {
					return ov.Content
				}
			}
			return item.BuiltinText
		}
	}
	return ""
}

// AdminVideoAgentOverview returns environment probe health, counts, settings,
// and billing reconciliation guidance.
func (s *Service) AdminVideoAgentOverview(actor *model.User) (*VideoAgentOverview, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	counts, err := s.repo.VideoReplicationOverviewCounts()
	if err != nil {
		return nil, err
	}
	knowledge, _ := loadBuiltinVideoKnowledge()
	return &VideoAgentOverview{
		EnvHealth:             s.CommerceEnvHealth(),
		Counts:                counts,
		Settings:              s.loadVideoAgentSettings(),
		KnowledgeCount:        len(knowledge),
		BillingReconcileNote:  videoAgentBillingNote,
		BillingReconcileRoute: "/api/admin/billing-orders/:id/resolve",
	}, nil
}

// AdminGetVideoAgentSettings reads persisted video replication settings.
func (s *Service) AdminGetVideoAgentSettings(actor *model.User) (*VideoAgentSettings, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	cfg := s.loadVideoAgentSettings()
	return &cfg, nil
}

// AdminUpdateVideoAgentSettings validates and saves system_settings["commerce_video_agent_settings"].
func (s *Service) AdminUpdateVideoAgentSettings(actor *model.User, input VideoAgentSettings) (*VideoAgentSettings, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	if input.AnalysisFeeMicrocredits < 0 {
		return nil, BadAuthRequest("分析费用不能为负数")
	}
	if input.MaxDurationSec <= 0 {
		input.MaxDurationSec = int(VideoReplicationMaxDurationMs / 1000)
	}
	if input.MaxDurationSec > int(VideoReplicationMaxDurationMs/1000) {
		return nil, BadAuthRequest("最大参考视频时长不能超过 120 秒")
	}
	if input.MaxSegments <= 0 {
		input.MaxSegments = VideoReplicationMaxSegments
	}
	if input.MaxSegments > VideoReplicationMaxSegments {
		return nil, BadAuthRequest("最大分段数不能超过 15 段")
	}
	layout := strings.TrimSpace(input.ComparisonLayout)
	if layout == "" {
		layout = "side_by_side"
	}
	if layout != "side_by_side" && layout != "top_bottom" {
		return nil, BadAuthRequest("对比布局仅支持 side_by_side 或 top_bottom")
	}
	cfg := VideoAgentSettings{
		AnalysisFeeMicrocredits: input.AnalysisFeeMicrocredits,
		DefaultVideoModelID:     strings.TrimSpace(input.DefaultVideoModelID),
		DefaultVoiceID:          strings.TrimSpace(input.DefaultVoiceID),
		MaxDurationSec:          input.MaxDurationSec,
		MaxSegments:             input.MaxSegments,
		ComparisonLayout:        layout,
		AnalysisSystemPrompt:    strings.TrimSpace(input.AnalysisSystemPrompt),
		EnabledModels:           input.EnabledModels,
		UpdatedAt:               time.Now().UTC().Format(time.RFC3339),
		UpdatedBy:               actor.ID,
	}
	encoded, err := json.Marshal(cfg)
	if err != nil {
		return nil, err
	}
	if err := s.repo.SaveSystemSetting(&model.SystemSetting{
		Key:       commerceVideoAgentSettingsKey,
		ValueJSON: string(encoded),
		UpdatedBy: actor.ID,
	}); err != nil {
		return nil, err
	}
	return &cfg, nil
}

// AdminListVideoAgentKnowledge returns built-in model knowledge files merged with admin overrides.
func (s *Service) AdminListVideoAgentKnowledge(actor *model.User) ([]VideoKnowledgeItem, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	items, err := loadBuiltinVideoKnowledge()
	if err != nil {
		return nil, err
	}
	overrides := s.loadVideoKnowledgeOverrides()
	for i := range items {
		ov, ok := overrides[items[i].ID]
		if !ok {
			continue
		}
		items[i].Overridden = true
		items[i].UpdatedAt = ov.UpdatedAt
		items[i].UpdatedBy = ov.UpdatedBy
		if ov.Enabled != nil {
			items[i].Enabled = *ov.Enabled
		}
		if strings.TrimSpace(ov.Content) != "" {
			items[i].OverrideText = ov.Content
			items[i].EffectiveText = ov.Content
		}
	}
	return items, nil
}

// AdminPatchVideoAgentKnowledge updates or resets an override in system_settings["commerce_video_knowledge_overrides"].
func (s *Service) AdminPatchVideoAgentKnowledge(actor *model.User, patch VideoKnowledgePatchInput) ([]VideoKnowledgeItem, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	id := strings.TrimSpace(patch.ID)
	id = filepath.Base(strings.TrimSuffix(id, ".md"))
	if id == "" || id == "." || id == string(os.PathSeparator) {
		return nil, BadAuthRequest("知识库条目 ID 不能为空")
	}
	items, err := loadBuiltinVideoKnowledge()
	if err != nil {
		return nil, err
	}
	found := false
	for _, item := range items {
		if item.ID == id {
			found = true
			break
		}
	}
	if !found {
		return nil, NotFound("未找到对应的模型知识库条目：" + id)
	}
	overrides := s.loadVideoKnowledgeOverrides()
	if patch.Reset {
		delete(overrides, id)
	} else {
		ov := overrides[id]
		if patch.Content != nil {
			ov.Content = *patch.Content
		}
		if patch.Enabled != nil {
			val := *patch.Enabled
			ov.Enabled = &val
		}
		ov.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		ov.UpdatedBy = actor.ID
		overrides[id] = ov
	}
	encoded, err := json.Marshal(overrides)
	if err != nil {
		return nil, err
	}
	if err := s.repo.SaveSystemSetting(&model.SystemSetting{
		Key:       commerceVideoKnowledgeOverridesKey,
		ValueJSON: string(encoded),
		UpdatedBy: actor.ID,
	}); err != nil {
		return nil, err
	}
	return s.AdminListVideoAgentKnowledge(actor)
}

// AdminListVideoAgentTasks returns paginated video replication runs and analyses.
func (s *Service) AdminListVideoAgentTasks(actor *model.User, status string, page, pageSize int) (*VideoAgentTasksResult, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	filter := repository.VideoReplicationTaskFilter{
		Status:   strings.TrimSpace(status),
		Page:     page,
		PageSize: pageSize,
	}
	runs, runsTotal, err := s.repo.AdminListVideoReplicationRuns(filter)
	if err != nil {
		return nil, err
	}
	analyses, analysesTotal, err := s.repo.AdminListVideoReplicationAnalyses(filter)
	if err != nil {
		return nil, err
	}
	return &VideoAgentTasksResult{
		Runs:          runs,
		RunsTotal:     runsTotal,
		Analyses:      analyses,
		AnalysesTotal: analysesTotal,
	}, nil
}

// AdminCancelVideoAgentTask cancels either a run or an analysis by ID, refunding
// pending/unsettled charges as appropriate.
func (s *Service) AdminCancelVideoAgentTask(ctx context.Context, actor *model.User, kind, id string) (any, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, BadAuthRequest("缺少任务 ID")
	}
	normalized := strings.ToLower(strings.TrimSpace(kind))
	if normalized == "analysis" {
		analysis, err := s.repo.VideoReplicationAnalysisByID(id)
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return nil, NotFound("分析任务不存在")
			}
			return nil, err
		}
		return s.CancelVideoReplicationAnalysis(analysis.UserID, analysis.ID)
	}
	if normalized == "run" {
		run, err := s.repo.VideoReplicationRunByID(id)
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return nil, NotFound("复刻任务不存在")
			}
			return nil, err
		}
		return s.CancelVideoReplicationRun(ctx, run.UserID, run.ID)
	}
	// Auto-detect by ID if kind is omitted.
	if run, err := s.repo.VideoReplicationRunByID(id); err == nil && run != nil {
		return s.CancelVideoReplicationRun(ctx, run.UserID, run.ID)
	}
	if analysis, err := s.repo.VideoReplicationAnalysisByID(id); err == nil && analysis != nil {
		return s.CancelVideoReplicationAnalysis(analysis.UserID, analysis.ID)
	}
	return nil, NotFound("未找到对应的复刻任务或分析任务")
}
