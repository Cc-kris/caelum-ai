package model

import "time"

// ShopScriptProject stores a structured e-commerce livestream/short-video script
// project with shots, director method, selected skills, and character snapshot.
type ShopScriptProject struct {
	ID                    string    `json:"id" gorm:"primaryKey;size:36"`
	UserID                string    `json:"userId" gorm:"size:36;not null;index:idx_shop_script_proj_user_updated,priority:1"`
	Title                 string    `json:"title" gorm:"size:200;not null"`
	ProductInfoJSON       string    `json:"productInfoJson,omitempty" gorm:"type:text"`
	DirectorMethod        string    `json:"directorMethod,omitempty" gorm:"size:80"`
	SelectedSkillsJSON    string    `json:"selectedSkillsJson,omitempty" gorm:"type:text"`
	CharacterID           string    `json:"characterId,omitempty" gorm:"size:36;index"`
	CharacterSnapshotJSON string    `json:"characterSnapshotJson,omitempty" gorm:"type:text"`
	ShotsJSON             string    `json:"shotsJson,omitempty" gorm:"type:text"`
	TotalDurationSec      int       `json:"totalDurationSec" gorm:"not null;default:0"`
	Status                string    `json:"status" gorm:"size:24;not null;default:'draft';index"`
	CreatedAt             time.Time `json:"createdAt"`
	UpdatedAt             time.Time `json:"updatedAt" gorm:"index:idx_shop_script_proj_user_updated,priority:2"`
}

func (ShopScriptProject) TableName() string { return "shop_script_projects" }

// ShopScriptCharacter stores a reusable host/presenter persona and optional voice binding.
type ShopScriptCharacter struct {
	ID               string    `json:"id" gorm:"primaryKey;size:36"`
	UserID           string    `json:"userId" gorm:"size:36;not null;index"`
	Name             string    `json:"name" gorm:"size:120;not null"`
	Persona          string    `json:"persona,omitempty" gorm:"type:text"`
	Tone             string    `json:"tone,omitempty" gorm:"size:160"`
	AvatarResourceID string    `json:"avatarResourceId,omitempty" gorm:"size:36;index"`
	VoiceID          string    `json:"voiceId,omitempty" gorm:"size:36;index"`
	MetadataJSON     string    `json:"metadataJson,omitempty" gorm:"type:text"`
	CreatedAt        time.Time `json:"createdAt"`
	UpdatedAt        time.Time `json:"updatedAt"`
}

func (ShopScriptCharacter) TableName() string { return "shop_script_characters" }
