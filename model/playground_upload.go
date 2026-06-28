package model

import "time"

type PlaygroundUpload struct {
	ID           string     `json:"id" gorm:"type:varchar(64);primaryKey"`
	UserID       int        `json:"user_id" gorm:"index:idx_playground_upload_user_type"`
	Kind         string     `json:"kind" gorm:"type:varchar(16);index:idx_playground_upload_user_type"`
	MimeType     string     `json:"mime_type" gorm:"type:varchar(128)"`
	OriginalName string     `json:"original_name" gorm:"type:varchar(255)"`
	Bucket       string     `json:"bucket" gorm:"type:varchar(128)"`
	ObjectKey    string     `json:"object_key" gorm:"type:varchar(512);index"`
	Size         int64      `json:"size"`
	ExpiresAt    int64      `json:"expires_at" gorm:"index"`
	DeletedAt    *time.Time `json:"deleted_at" gorm:"index"`
	CreatedAt    int64      `json:"created_at" gorm:"autoCreateTime"`
	UpdatedAt    int64      `json:"updated_at" gorm:"autoUpdateTime"`
}

func CreatePlaygroundUpload(upload *PlaygroundUpload) error {
	return DB.Create(upload).Error
}

func GetPlaygroundUploadForUser(id string, userID int) (*PlaygroundUpload, error) {
	var upload PlaygroundUpload
	err := DB.Where("id = ? AND user_id = ? AND deleted_at IS NULL", id, userID).First(&upload).Error
	return &upload, err
}

func FindExpiredPlaygroundUploads(now int64, limit int) ([]PlaygroundUpload, error) {
	var uploads []PlaygroundUpload
	err := DB.Where("expires_at <= ? AND deleted_at IS NULL", now).
		Order("expires_at ASC").
		Limit(limit).
		Find(&uploads).Error
	return uploads, err
}

func MarkPlaygroundUploadDeleted(id string) error {
	now := time.Now()
	return DB.Model(&PlaygroundUpload{}).Where("id = ?", id).Update("deleted_at", &now).Error
}
