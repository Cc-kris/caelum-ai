package app

import "strings"

type VideoReplicationModelOption struct {
	ID                     string `json:"id"`
	Name                   string `json:"name"`
	Recommended            bool   `json:"recommended"`
	Tag                    string `json:"tag"`
	MaxDurationSec         int    `json:"maxDurationSec"`
	MaxSegmentMicrocredits int64  `json:"maxSegmentMicrocredits"`
	Available              bool   `json:"available"`
}

type VideoReplicationModelCatalog struct {
	Models              []VideoReplicationModelOption `json:"models"`
	DefaultVideoModelID string                        `json:"defaultVideoModelId"`
}

type VideoReplicationCapabilities struct {
	MaxDurationSec           int    `json:"maxDurationSec"`
	MaxSegments              int    `json:"maxSegments"`
	ComparisonLayout         string `json:"comparisonLayout"`
	LinkParsingEnabled       bool   `json:"linkParsingEnabled"`
	OCREnabled               bool   `json:"ocrEnabled"`
	VoiceCloningEnabled      bool   `json:"voiceCloningEnabled"`
	ComparisonExportEnabled  bool   `json:"comparisonExportEnabled"`
	MaxConcurrentRunsPerUser int    `json:"maxConcurrentRunsPerUser"`
	ChromiumReady            bool   `json:"chromiumReady"`
	WhisperReady             bool   `json:"whisperReady"`
}

func effectiveVideoReplicationLimits(settings VideoAgentSettings) (int64, int) {
	maxDuration := int64(settings.MaxDurationSec) * 1000
	if maxDuration <= 0 || maxDuration > VideoReplicationMaxDurationMs {
		maxDuration = VideoReplicationMaxDurationMs
	}
	maxSegments := settings.MaxSegments
	if maxSegments <= 0 || maxSegments > VideoReplicationMaxSegments {
		maxSegments = VideoReplicationMaxSegments
	}
	return maxDuration, maxSegments
}

func (s *Service) VideoReplicationModels(userID string) (*VideoReplicationModelCatalog, error) {
	access, err := s.userGroupAccess(strings.TrimSpace(userID))
	if err != nil {
		return nil, err
	}
	models, err := s.PublicLogicalModels(access, &ModelRequestIntent{Capability: "video"})
	if err != nil {
		return nil, err
	}
	settings := s.loadVideoAgentSettings()
	allowed := make(map[string]bool, len(settings.EnabledModels))
	for _, id := range settings.EnabledModels {
		allowed[strings.TrimSpace(id)] = true
	}
	items := make([]VideoReplicationModelOption, 0)
	for _, item := range models {
		if item.Capability != "video" || !allowed[item.ID] {
			continue
		}
		cfg := settings.ModelConfigs[item.ID]
		items = append(items, VideoReplicationModelOption{ID: item.ID, Name: item.Name, Recommended: cfg.Recommended || item.ID == settings.DefaultVideoModelID, Tag: cfg.Tag, MaxDurationSec: settings.MaxDurationSec, MaxSegmentMicrocredits: cfg.MaxSegmentMicrocredits, Available: item.Available})
	}
	return &VideoReplicationModelCatalog{Models: items, DefaultVideoModelID: settings.DefaultVideoModelID}, nil
}

func (s *Service) VideoReplicationCapabilities() VideoReplicationCapabilities {
	settings := s.loadVideoAgentSettings()
	health := s.CommerceEnvHealth()
	return VideoReplicationCapabilities{MaxDurationSec: settings.MaxDurationSec, MaxSegments: settings.MaxSegments, ComparisonLayout: settings.ComparisonLayout, LinkParsingEnabled: settings.LinkParsingEnabled, OCREnabled: settings.OCREnabled, VoiceCloningEnabled: settings.VoiceCloningEnabled, ComparisonExportEnabled: settings.ComparisonExportEnabled, MaxConcurrentRunsPerUser: settings.MaxConcurrentRunsPerUser, ChromiumReady: health.ChromiumReady, WhisperReady: health.WhisperReady}
}
