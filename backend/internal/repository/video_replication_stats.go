package repository

import (
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

type VideoAgentStatusCounts struct {
	Total     int64 `json:"total"`
	Succeeded int64 `json:"succeeded"`
	Failed    int64 `json:"failed"`
	Canceled  int64 `json:"canceled"`
	Running   int64 `json:"running"`
}

type VideoAgentPeriodStats struct {
	Analyses VideoAgentStatusCounts `json:"analyses"`
	Runs     VideoAgentStatusCounts `json:"runs"`
	Clips    VideoAgentStatusCounts `json:"clips"`
}

func videoAgentStatusCounts(db *gorm.DB, modelValue any, since time.Time) (VideoAgentStatusCounts, error) {
	var rows []struct {
		Status string
		Count  int64
	}
	query := db.Model(modelValue)
	if !since.IsZero() {
		query = query.Where("created_at >= ?", since)
	}
	if err := query.Select("status, count(*) AS count").Group("status").Scan(&rows).Error; err != nil {
		return VideoAgentStatusCounts{}, err
	}
	counts := VideoAgentStatusCounts{}
	for _, row := range rows {
		counts.Total += row.Count
		switch row.Status {
		case model.VideoReplicationStatusSucceeded, model.VideoReplicationStatusCompleted:
			counts.Succeeded += row.Count
		case model.VideoReplicationStatusFailed:
			counts.Failed += row.Count
		case model.VideoReplicationStatusCanceled:
			counts.Canceled += row.Count
		case model.VideoReplicationStatusRunning, model.VideoReplicationStatusPending, model.VideoReplicationStatusQueued:
			counts.Running += row.Count
		}
	}
	return counts, nil
}

func (r *Repository) VideoAgentPeriodStats(since time.Time) (VideoAgentPeriodStats, error) {
	analyses, err := videoAgentStatusCounts(r.db, &model.VideoReplicationAnalysis{}, since)
	if err != nil {
		return VideoAgentPeriodStats{}, err
	}
	runs, err := videoAgentStatusCounts(r.db, &model.VideoReplicationRun{}, since)
	if err != nil {
		return VideoAgentPeriodStats{}, err
	}
	clips, err := videoAgentStatusCounts(r.db, &model.ShopClipAttempt{}, since)
	if err != nil {
		return VideoAgentPeriodStats{}, err
	}
	return VideoAgentPeriodStats{Analyses: analyses, Runs: runs, Clips: clips}, nil
}
