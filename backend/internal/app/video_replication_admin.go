package app

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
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
	commerceVideoAgentSettingsKey             = "commerce_video_agent_settings"
	commerceVideoKnowledgeOverridesKey        = "commerce_video_model_knowledge_overrides"
	legacyVideoModelKnowledgeOverridesKey     = "commerce_video_knowledge_overrides"
	commerceVideoReplicationSkillOverridesKey = "commerce_video_replication_skill_overrides"
	videoAgentBillingNote                     = "账单核对统一复用管理员人工核对接口（svc.ResolveBillingOrder），不另建重复核对逻辑。"
)

//go:embed video_replication_knowledge/*.md
var embeddedVideoReplicationKnowledge embed.FS

//go:embed replication_skills/*/SKILL.md
var embeddedVideoReplicationSkills embed.FS

// VideoAgentSettings stores admin-configurable defaults for the video replication subsystem.
type VideoAgentModelConfig struct {
	Recommended            bool   `json:"recommended"`
	Tag                    string `json:"tag,omitempty"`
	MaxSegmentMicrocredits int64  `json:"maxSegmentMicrocredits"`
}

type VideoAgentSettings struct {
	AnalysisFeeMicrocredits  int64                            `json:"analysisFeeMicrocredits"`
	DefaultVideoModelID      string                           `json:"defaultVideoModelId,omitempty"`
	DefaultVoiceID           string                           `json:"defaultVoiceId,omitempty"`
	MaxDurationSec           int                              `json:"maxDurationSec"`
	MaxSegments              int                              `json:"maxSegments"`
	ComparisonLayout         string                           `json:"comparisonLayout"`
	AnalysisSystemPrompt     string                           `json:"analysisSystemPrompt,omitempty"`
	EnabledModels            []string                         `json:"enabledModels,omitempty"`
	LinkParsingEnabled       bool                             `json:"linkParsingEnabled"`
	OCREnabled               bool                             `json:"ocrEnabled"`
	VoiceCloningEnabled      bool                             `json:"voiceCloningEnabled"`
	ComparisonExportEnabled  bool                             `json:"comparisonExportEnabled"`
	MaxConcurrentRunsPerUser int                              `json:"maxConcurrentRunsPerUser"`
	AnalysisLogicalModelID   string                           `json:"analysisLogicalModelId,omitempty"`
	ScriptLogicalModelID     string                           `json:"scriptLogicalModelId,omitempty"`
	TTSLogicalModelID        string                           `json:"ttsLogicalModelId,omitempty"`
	VoiceCloneChannelModelID string                           `json:"voiceCloneChannelModelId,omitempty"`
	ModelConfigs             map[string]VideoAgentModelConfig `json:"modelConfigs,omitempty"`
	UpdatedAt                string                           `json:"updatedAt,omitempty"`
	UpdatedBy                string                           `json:"updatedBy,omitempty"`
}

// VideoKnowledgeItem represents a model-specific prompt knowledge file with optional admin override.
type VideoKnowledgeItem struct {
	ID             string `json:"id"`
	Kind           string `json:"kind"`
	Filename       string `json:"filename,omitempty"`
	Title          string `json:"title,omitempty"`
	Name           string `json:"name"`
	Category       string `json:"category"`
	Description    string `json:"description"`
	BuiltinText    string `json:"builtinContent,omitempty"`
	DefaultContent string `json:"defaultContent"`
	Content        string `json:"content"`
	OverrideText   string `json:"overrideContent,omitempty"`
	EffectiveText  string `json:"effectiveContent,omitempty"`
	Enabled        bool   `json:"enabled"`
	HasOverride    bool   `json:"hasOverride"`
	Overridden     bool   `json:"overridden,omitempty"`
	UpdatedAt      string `json:"updatedAt,omitempty"`
	UpdatedBy      string `json:"updatedBy,omitempty"`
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
	Kind    string  `json:"kind,omitempty"`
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
	Today                 repository.VideoAgentPeriodStats          `json:"today"`
	Last7Days             repository.VideoAgentPeriodStats          `json:"last7Days"`
}

// VideoAgentTasksResult is returned by GET /api/admin/video-agent/tasks.
type VideoAgentTasksResult struct {
	Runs          []model.VideoReplicationRun      `json:"runs"`
	RunsTotal     int64                            `json:"runsTotal"`
	Analyses      []model.VideoReplicationAnalysis `json:"analyses"`
	AnalysesTotal int64                            `json:"analysesTotal"`
	Clips         []model.ShopClipAttempt          `json:"clips"`
	ClipsTotal    int64                            `json:"clipsTotal"`
}

func defaultVideoAgentSettings() VideoAgentSettings {
	return VideoAgentSettings{
		AnalysisFeeMicrocredits:  0,
		MaxDurationSec:           int(VideoReplicationMaxDurationMs / 1000),
		MaxSegments:              VideoReplicationMaxSegments,
		ComparisonLayout:         "side_by_side",
		LinkParsingEnabled:       true,
		OCREnabled:               true,
		VoiceCloningEnabled:      true,
		ComparisonExportEnabled:  true,
		MaxConcurrentRunsPerUser: 2,
		ModelConfigs:             map[string]VideoAgentModelConfig{},
	}
}

func (s *Service) loadVideoAgentSettings() VideoAgentSettings {
	cfg, err := s.loadVideoAgentSettingsStrict()
	if err != nil {
		return defaultVideoAgentSettings()
	}
	return cfg
}

func (s *Service) loadVideoAgentSettingsStrict() (VideoAgentSettings, error) {
	if s == nil || s.repo == nil {
		return VideoAgentSettings{}, errors.New("视频复刻配置服务未初始化")
	}
	row, err := s.repo.SystemSetting(commerceVideoAgentSettingsKey)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return defaultVideoAgentSettings(), nil
	}
	if err != nil {
		return VideoAgentSettings{}, fmt.Errorf("读取视频复刻配置失败：%w", err)
	}
	var saved *VideoAgentSettings
	if err := json.Unmarshal([]byte(row.ValueJSON), &saved); err != nil || saved == nil {
		return VideoAgentSettings{}, errors.New("视频复刻配置格式无效")
	}
	cfg := defaultVideoAgentSettings()
	var presence map[string]json.RawMessage
	_ = json.Unmarshal([]byte(row.ValueJSON), &presence)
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
	cfg.AnalysisLogicalModelID = strings.TrimSpace(saved.AnalysisLogicalModelID)
	cfg.ScriptLogicalModelID = strings.TrimSpace(saved.ScriptLogicalModelID)
	cfg.TTSLogicalModelID = strings.TrimSpace(saved.TTSLogicalModelID)
	cfg.VoiceCloneChannelModelID = strings.TrimSpace(saved.VoiceCloneChannelModelID)
	if saved.ModelConfigs != nil {
		cfg.ModelConfigs = saved.ModelConfigs
	}
	if _, ok := presence["linkParsingEnabled"]; ok {
		cfg.LinkParsingEnabled = saved.LinkParsingEnabled
	}
	if _, ok := presence["ocrEnabled"]; ok {
		cfg.OCREnabled = saved.OCREnabled
	}
	if _, ok := presence["voiceCloningEnabled"]; ok {
		cfg.VoiceCloningEnabled = saved.VoiceCloningEnabled
	}
	if _, ok := presence["comparisonExportEnabled"]; ok {
		cfg.ComparisonExportEnabled = saved.ComparisonExportEnabled
	}
	if saved.MaxConcurrentRunsPerUser >= 1 && saved.MaxConcurrentRunsPerUser <= 10 {
		cfg.MaxConcurrentRunsPerUser = saved.MaxConcurrentRunsPerUser
	}
	cfg.UpdatedAt = saved.UpdatedAt
	cfg.UpdatedBy = saved.UpdatedBy
	return cfg, nil
}

func (s *Service) loadVideoKnowledgeOverrides() map[string]VideoKnowledgeOverride {
	overrides := make(map[string]VideoKnowledgeOverride)
	if s == nil || s.repo == nil {
		return overrides
	}
	row, err := s.repo.SystemSettingOptional(commerceVideoKnowledgeOverridesKey)
	if err != nil || row == nil || strings.TrimSpace(row.ValueJSON) == "" {
		row, err = s.repo.SystemSettingOptional(legacyVideoModelKnowledgeOverridesKey)
	}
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
	now := time.Now().UTC()
	today, err := s.repo.VideoAgentPeriodStats(time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC))
	if err != nil {
		return nil, err
	}
	last7Days, err := s.repo.VideoAgentPeriodStats(now.AddDate(0, 0, -7))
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
		Today:                 today,
		Last7Days:             last7Days,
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
	if input.MaxConcurrentRunsPerUser == 0 {
		input.MaxConcurrentRunsPerUser = s.loadVideoAgentSettings().MaxConcurrentRunsPerUser
	}
	if input.MaxConcurrentRunsPerUser < 1 || input.MaxConcurrentRunsPerUser > 10 {
		return nil, BadAuthRequest("每用户并发复刻任务数必须在 1 到 10 之间")
	}
	layout := strings.TrimSpace(input.ComparisonLayout)
	if layout == "" {
		layout = "side_by_side"
	}
	if layout != "side_by_side" && layout != "top_bottom" {
		return nil, BadAuthRequest("对比布局仅支持 side_by_side 或 top_bottom")
	}
	cfg := VideoAgentSettings{
		AnalysisFeeMicrocredits:  input.AnalysisFeeMicrocredits,
		DefaultVideoModelID:      strings.TrimSpace(input.DefaultVideoModelID),
		DefaultVoiceID:           strings.TrimSpace(input.DefaultVoiceID),
		MaxDurationSec:           input.MaxDurationSec,
		MaxSegments:              input.MaxSegments,
		ComparisonLayout:         layout,
		AnalysisSystemPrompt:     strings.TrimSpace(input.AnalysisSystemPrompt),
		EnabledModels:            input.EnabledModels,
		LinkParsingEnabled:       input.LinkParsingEnabled,
		OCREnabled:               input.OCREnabled,
		VoiceCloningEnabled:      input.VoiceCloningEnabled,
		ComparisonExportEnabled:  input.ComparisonExportEnabled,
		MaxConcurrentRunsPerUser: input.MaxConcurrentRunsPerUser,
		AnalysisLogicalModelID:   strings.TrimSpace(input.AnalysisLogicalModelID),
		ScriptLogicalModelID:     strings.TrimSpace(input.ScriptLogicalModelID),
		TTSLogicalModelID:        strings.TrimSpace(input.TTSLogicalModelID),
		VoiceCloneChannelModelID: strings.TrimSpace(input.VoiceCloneChannelModelID),
		ModelConfigs:             input.ModelConfigs,
		UpdatedAt:                time.Now().UTC().Format(time.RFC3339),
		UpdatedBy:                actor.ID,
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
func (s *Service) AdminListVideoAgentKnowledge(actor *model.User, requestedKind ...string) ([]VideoKnowledgeItem, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	kind := "model"
	if len(requestedKind) > 0 && strings.TrimSpace(requestedKind[0]) != "" {
		kind = strings.ToLower(strings.TrimSpace(requestedKind[0]))
	}
	if kind == "replication" {
		items := make([]VideoKnowledgeItem, 0, 9)
		entries, err := fs.ReadDir(embeddedVideoReplicationSkills, "replication_skills")
		if err != nil {
			return nil, err
		}
		overrides := map[string]VideoKnowledgeOverride{}
		if setting, settingErr := s.repo.SystemSettingOptional(commerceVideoReplicationSkillOverridesKey); settingErr == nil && setting != nil {
			_ = json.Unmarshal([]byte(setting.ValueJSON), &overrides)
		}
		for _, entry := range entries {
			if !entry.IsDir() {
				continue
			}
			id := entry.Name()
			raw, readErr := embeddedVideoReplicationSkills.ReadFile("replication_skills/" + id + "/SKILL.md")
			if readErr != nil {
				continue
			}
			ov := overrides[id]
			content := string(raw)
			if strings.TrimSpace(ov.Content) != "" {
				content = ov.Content
			}
			enabled := ov.Enabled == nil || *ov.Enabled
			items = append(items, VideoKnowledgeItem{ID: id, Kind: kind, Name: id, Title: id, Category: "replication", Description: id, DefaultContent: string(raw), Content: content, BuiltinText: string(raw), EffectiveText: content, Enabled: enabled, HasOverride: strings.TrimSpace(ov.Content) != "" || ov.Enabled != nil, Overridden: strings.TrimSpace(ov.Content) != "" || ov.Enabled != nil, UpdatedAt: ov.UpdatedAt, UpdatedBy: ov.UpdatedBy})
		}
		return items, nil
	}
	if kind == "script" {
		skills, err := loadBuiltinShopScriptSkills()
		if err != nil {
			return nil, err
		}
		overrides := s.loadShopScriptKnowledgeOverrides()
		items := make([]VideoKnowledgeItem, 0, len(skills)+len(builtinShopScriptDirectorMethods))
		for _, skill := range skills {
			disabled, custom := shopScriptItemDisabled(skill.ID, skill.Name, "skill:", overrides.DisabledSkills, overrides.Skills)
			content := skill.Instructions
			if custom != "" {
				content = custom
			}
			items = append(items, VideoKnowledgeItem{ID: skill.ID, Kind: kind, Name: skill.Name, Category: "skill", Description: skill.Description, DefaultContent: skill.Instructions, Content: content, Enabled: !disabled, HasOverride: custom != "" || overrides.Skills[skill.ID].Enabled != nil})
		}
		for _, spec := range builtinShopScriptDirectorMethods {
			method := buildShopScriptDirectorMethod(spec)
			disabled, custom := shopScriptItemDisabled(method.ID, method.Label, "director:", overrides.DisabledDirectorMethods, overrides.DirectorMethods)
			content := method.Instructions
			if custom != "" {
				content = custom
			}
			itemID := "director:" + method.ID
			items = append(items, VideoKnowledgeItem{ID: itemID, Kind: kind, Name: method.Name, Category: "directorMethod", Description: method.Label, DefaultContent: method.Instructions, Content: content, Enabled: !disabled, HasOverride: custom != "" || overrides.DirectorMethods[method.ID].Enabled != nil})
		}
		return items, nil
	}
	if kind != "model" {
		return nil, BadAuthRequest("knowledge kind 仅支持 model、replication 或 script")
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
		items[i].HasOverride = items[i].Overridden
	}
	for i := range items {
		items[i].Kind = "model"
		items[i].Name = items[i].Title
		items[i].Category = "model"
		items[i].Description = items[i].Title
		items[i].DefaultContent = items[i].BuiltinText
		items[i].Content = items[i].EffectiveText
	}
	return items, nil
}

// AdminPatchVideoAgentKnowledge updates or resets an override in system_settings["commerce_video_knowledge_overrides"].
func (s *Service) AdminPatchVideoAgentKnowledge(actor *model.User, patch VideoKnowledgePatchInput) ([]VideoKnowledgeItem, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	kind := strings.ToLower(strings.TrimSpace(patch.Kind))
	if kind == "" {
		kind = "model"
	}
	if kind == "replication" {
		id := filepath.Base(strings.TrimSpace(patch.ID))
		if _, err := embeddedVideoReplicationSkills.ReadFile("replication_skills/" + id + "/SKILL.md"); err != nil {
			return nil, NotFound("未找到对应的复刻技能：" + id)
		}
		overrides := map[string]VideoKnowledgeOverride{}
		if setting, err := s.repo.SystemSettingOptional(commerceVideoReplicationSkillOverridesKey); err == nil && setting != nil {
			_ = json.Unmarshal([]byte(setting.ValueJSON), &overrides)
		}
		if patch.Reset {
			delete(overrides, id)
		} else {
			item := overrides[id]
			if patch.Content != nil {
				item.Content = *patch.Content
			}
			if patch.Enabled != nil {
				value := *patch.Enabled
				item.Enabled = &value
			}
			item.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
			item.UpdatedBy = actor.ID
			overrides[id] = item
		}
		encoded, err := json.Marshal(overrides)
		if err != nil {
			return nil, err
		}
		if err := s.repo.SaveSystemSetting(&model.SystemSetting{Key: commerceVideoReplicationSkillOverridesKey, ValueJSON: string(encoded), UpdatedBy: actor.ID}); err != nil {
			return nil, err
		}
		return s.AdminListVideoAgentKnowledge(actor, kind)
	}
	if kind == "script" {
		id := strings.TrimSpace(patch.ID)
		isDirector := strings.HasPrefix(id, "director:")
		baseID := strings.TrimPrefix(id, "director:")
		found := false
		if isDirector {
			for _, method := range builtinShopScriptDirectorMethods {
				if method.id == baseID {
					found = true
					break
				}
			}
		} else {
			entries, loadErr := loadBuiltinShopScriptSkills()
			if loadErr != nil {
				return nil, loadErr
			}
			for _, skill := range entries {
				if skill.ID == baseID {
					found = true
					break
				}
			}
		}
		if !found {
			return nil, NotFound("未找到对应的带货剧本知识条目：" + id)
		}
		overrides := s.loadShopScriptKnowledgeOverrides()
		var target map[string]ShopScriptKnowledgeOverride
		if isDirector {
			if overrides.DirectorMethods == nil {
				overrides.DirectorMethods = map[string]ShopScriptKnowledgeOverride{}
			}
			target = overrides.DirectorMethods
		} else {
			if overrides.Skills == nil {
				overrides.Skills = map[string]ShopScriptKnowledgeOverride{}
			}
			target = overrides.Skills
		}
		if patch.Reset {
			delete(target, baseID)
		} else {
			item := target[baseID]
			if patch.Content != nil {
				item.Content = *patch.Content
			}
			if patch.Enabled != nil {
				value := *patch.Enabled
				item.Enabled = &value
			}
			target[baseID] = item
		}
		encoded, err := json.Marshal(overrides)
		if err != nil {
			return nil, err
		}
		if err := s.repo.SaveSystemSetting(&model.SystemSetting{Key: CommerceVideoKnowledgeOverridesKey, ValueJSON: string(encoded), UpdatedBy: actor.ID}); err != nil {
			return nil, err
		}
		return s.AdminListVideoAgentKnowledge(actor, kind)
	}
	if kind != "model" {
		return nil, BadAuthRequest("knowledge kind 仅支持 model、replication 或 script")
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
	return s.AdminListVideoAgentKnowledge(actor, kind)
}

// AdminListVideoAgentTasks returns paginated video replication runs and analyses.
func (s *Service) AdminListVideoAgentTasks(actor *model.User, status, kind, userID, keyword string, page, pageSize int) (*VideoAgentTasksResult, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	kind = strings.ToLower(strings.TrimSpace(kind))
	if kind == "" {
		kind = "all"
	}
	if kind != "all" && kind != "analysis" && kind != "run" && kind != "clip" {
		return nil, BadAuthRequest("任务 kind 仅支持 all、analysis、run 或 clip")
	}
	filter := repository.VideoReplicationTaskFilter{Status: strings.TrimSpace(status), UserID: strings.TrimSpace(userID), Keyword: strings.TrimSpace(keyword), Page: page, PageSize: pageSize}
	result := &VideoAgentTasksResult{}
	var err error
	if kind == "all" || kind == "run" {
		result.Runs, result.RunsTotal, err = s.repo.AdminListVideoReplicationRuns(filter)
		if err != nil {
			return nil, err
		}
	}
	if kind == "all" || kind == "analysis" {
		result.Analyses, result.AnalysesTotal, err = s.repo.AdminListVideoReplicationAnalyses(filter)
		if err != nil {
			return nil, err
		}
	}
	if kind == "all" || kind == "clip" {
		result.Clips, result.ClipsTotal, err = s.repo.AdminListVideoAgentClips(filter)
		if err != nil {
			return nil, err
		}
	}
	return result, nil
}

type VideoAgentCancelReceipt struct {
	TerminatedCount     int      `json:"terminatedCount"`
	CancelPendingCount  int      `json:"cancelPendingCount"`
	CancelFailedCount   int      `json:"cancelFailedCount"`
	RefundedOrderCount  int      `json:"refundedOrderCount"`
	UncertainOrderCount int      `json:"uncertainOrderCount"`
	FailedItems         []string `json:"failedItems"`
}

func (r *VideoAgentCancelReceipt) fail(id, message string) {
	r.CancelFailedCount++
	r.FailedItems = append(r.FailedItems, fmt.Sprintf("%s: %s", id, redactUpstreamAddress(message)))
}

func (s *Service) includeVideoCancelBilling(r *VideoAgentCancelReceipt, ids []string) {
	seen := make(map[string]bool)
	for _, id := range ids {
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		order, err := s.repo.BillingOrder(id)
		if err != nil {
			r.fail(id, "账单查询失败")
			continue
		}
		switch order.Status {
		case model.BillingStatusRefunded:
			r.RefundedOrderCount++
		case model.BillingStatusUncertain:
			r.UncertainOrderCount++
		case model.BillingStatusReserved, model.BillingStatusRunning:
			r.CancelPendingCount++
		}
	}
}

func (s *Service) AdminCancelVideoAgentTask(ctx context.Context, actor *model.User, kind, id string) (*VideoAgentCancelReceipt, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, BadAuthRequest("缺少任务 ID")
	}
	kind = strings.ToLower(strings.TrimSpace(kind))
	receipt := &VideoAgentCancelReceipt{FailedItems: []string{}}
	if kind == "run" || kind == "" {
		run, err := s.repo.VideoReplicationRunByID(id)
		if err == nil {
			result, cancelErr := s.CancelVideoReplicationRun(ctx, run.UserID, id)
			if cancelErr == nil {
				return &result.VideoAgentCancelReceipt, nil
			}
			receipt.fail(id, cancelErr.Error())
			segments, err := s.repo.ListVideoReplicationSegments(id)
			if err != nil {
				receipt.fail(id, err.Error())
				return receipt, nil
			}
			var ids []string
			for _, seg := range segments {
				ids = append(ids, seg.BillingOrderID)
			}
			s.includeVideoCancelBilling(receipt, ids)
			return receipt, nil
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			receipt.fail(id, err.Error())
			return receipt, nil
		}
		if kind != "" {
			return nil, NotFound("复刻任务不存在")
		}
	}
	if kind == "analysis" || kind == "" {
		analysis, err := s.repo.VideoReplicationAnalysisByID(id)
		if err == nil {
			if _, err := s.cancelVideoAnalysis(analysis, receipt); err != nil {
				receipt.fail(id, err.Error())
			}
			s.includeVideoCancelBilling(receipt, []string{analysis.BillingOrderID})
			return receipt, nil
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			receipt.fail(id, err.Error())
			return receipt, nil
		}
		if kind != "" {
			return nil, NotFound("分析任务不存在")
		}
	}
	if kind != "" && kind != "clip" {
		return nil, BadAuthRequest("任务 kind 必须为 analysis、run 或 clip")
	}
	attempt, err := s.repo.ShopClipAttemptByID(id)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("成片任务不存在")
	}
	if err != nil {
		receipt.fail(id, err.Error())
		return receipt, nil
	}
	_, changed, err := s.repo.CancelShopClipAttemptForUser(attempt.UserID, attempt.ProjectID, id, time.Now().UTC())
	if err != nil {
		receipt.fail(id, err.Error())
	} else if changed {
		s.cancelShopClipJob(id)
		receipt.TerminatedCount++
	}
	ids, err := s.repo.VideoAgentOrderIDs(attempt.UserID, id)
	if err != nil {
		receipt.fail(id, "账单查询失败")
	} else {
		s.includeVideoCancelBilling(receipt, ids)
	}
	return receipt, nil
}
