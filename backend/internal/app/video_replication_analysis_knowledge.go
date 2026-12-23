package app

import (
	"encoding/json"
	"io/fs"
	"strings"
)

func (s *Service) videoReplicationAnalysisKnowledgeText() string {
	var sections []string
	models, err := loadBuiltinVideoKnowledge()
	if err == nil {
		overrides := s.loadVideoKnowledgeOverrides()
		for _, item := range models {
			if override, ok := overrides[item.ID]; ok && override.Enabled != nil && !*override.Enabled {
				continue
			}
			text := item.BuiltinText
			if override, ok := overrides[item.ID]; ok && strings.TrimSpace(override.Content) != "" {
				text = override.Content
			}
			sections = append(sections, "【模型知识："+item.ID+"】\n"+text)
		}
	}
	skillOverrides := map[string]VideoKnowledgeOverride{}
	if s != nil && s.repo != nil {
		if setting, settingErr := s.repo.SystemSettingOptional(commerceVideoReplicationSkillOverridesKey); settingErr == nil && setting != nil {
			_ = json.Unmarshal([]byte(setting.ValueJSON), &skillOverrides)
		}
	}
	entries, err := fs.ReadDir(embeddedVideoReplicationSkills, "replication_skills")
	if err == nil {
		for _, entry := range entries {
			if !entry.IsDir() {
				continue
			}
			path := "replication_skills/" + entry.Name() + "/SKILL.md"
			raw, readErr := embeddedVideoReplicationSkills.ReadFile(path)
			if readErr != nil {
				continue
			}
			text := string(raw)
			if override, ok := skillOverrides[entry.Name()]; ok {
				if override.Enabled != nil && !*override.Enabled {
					continue
				}
				if strings.TrimSpace(override.Content) != "" {
					text = override.Content
				}
			}
			sections = append(sections, "【复刻技能："+entry.Name()+"】\n"+text)
		}
	}
	return strings.Join(sections, "\n\n")
}
