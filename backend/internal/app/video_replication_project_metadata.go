package app

import (
	"encoding/json"
	"strings"

	"yingce/backend/internal/model"
)

func videoReplicationPackageVerified(raw string) bool {
	var brief struct {
		PackageVerified bool `json:"packageVerified"`
	}
	return json.Unmarshal([]byte(raw), &brief) == nil && brief.PackageVerified
}

func setVideoReplicationPackageVerified(raw string, verified bool) (string, error) {
	brief := map[string]any{}
	if strings.TrimSpace(raw) != "" {
		if err := json.Unmarshal([]byte(raw), &brief); err != nil {
			return "", err
		}
	}
	if brief == nil {
		brief = map[string]any{}
	}
	brief["packageVerified"] = verified
	encoded, err := json.Marshal(brief)
	return string(encoded), err
}

func exposeVideoReplicationProjectMetadata(project *model.VideoReplicationProject) {
	if project != nil {
		project.PackageVerified = videoReplicationPackageVerified(project.BriefJSON)
	}
}
