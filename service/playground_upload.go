package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/google/uuid"
)

const (
	playgroundUploadDefaultEndpoint = "http://127.0.0.1:9002"
	playgroundUploadDefaultBucket   = "new-api-playground-uploads"
	playgroundUploadDefaultRegion   = "us-east-1"
	playgroundUploadCleanupInterval = time.Hour
	playgroundUploadCleanupBatch    = 100
	playgroundUploadCleanupMaxBatch = 20
)

type PlaygroundUploadKind string

const (
	PlaygroundUploadImage PlaygroundUploadKind = "image"
	PlaygroundUploadVideo PlaygroundUploadKind = "video"
	PlaygroundUploadAudio PlaygroundUploadKind = "audio"
)

type PlaygroundUploadConfig struct {
	Endpoint       string
	AccessKey      string
	SecretKey      string
	Bucket         string
	Region         string
	ImageMaxBytes  int64
	VideoMaxBytes  int64
	AudioMaxBytes  int64
	ImageTTL       time.Duration
	VideoTTL       time.Duration
	AudioTTL       time.Duration
	CleanupEnabled bool
}

type PlaygroundUploadInput struct {
	UserID       int
	Kind         PlaygroundUploadKind
	OriginalName string
	MimeType     string
	Reader       io.Reader
	Size         int64
}

type PlaygroundUploadResult struct {
	ID           string `json:"id"`
	Kind         string `json:"kind"`
	MimeType     string `json:"mime_type"`
	OriginalName string `json:"original_name"`
	Size         int64  `json:"size"`
	ExpiresAt    int64  `json:"expires_at"`
}

type PlaygroundUploadData struct {
	MimeType string
	DataURL  string
}

type PlaygroundUploadObject struct {
	MimeType string
	Reader   io.ReadCloser
}

var (
	playgroundUploadClient     *s3.Client
	playgroundUploadConfig     PlaygroundUploadConfig
	playgroundUploadConfigOnce sync.Once
	playgroundUploadInitOnce   sync.Once
	playgroundUploadInitErr    error
)

func playgroundUploadEnvInt64(name string, fallback int64) int64 {
	value := strings.TrimSpace(os.Getenv(name))
	if value == "" {
		return fallback
	}
	parsed, err := strconv.ParseInt(value, 10, 64)
	if err != nil || parsed < 0 {
		return fallback
	}
	return parsed
}

func PlaygroundUploadConfigFromEnv() PlaygroundUploadConfig {
	playgroundUploadConfigOnce.Do(func() {
		playgroundUploadConfig = PlaygroundUploadConfig{
			Endpoint:       common.GetEnvOrDefaultString("PLAYGROUND_UPLOAD_S3_ENDPOINT", playgroundUploadDefaultEndpoint),
			AccessKey:      os.Getenv("PLAYGROUND_UPLOAD_S3_ACCESS_KEY"),
			SecretKey:      os.Getenv("PLAYGROUND_UPLOAD_S3_SECRET_KEY"),
			Bucket:         common.GetEnvOrDefaultString("PLAYGROUND_UPLOAD_S3_BUCKET", playgroundUploadDefaultBucket),
			Region:         common.GetEnvOrDefaultString("PLAYGROUND_UPLOAD_S3_REGION", playgroundUploadDefaultRegion),
			ImageMaxBytes:  playgroundUploadEnvInt64("PLAYGROUND_UPLOAD_IMAGE_MAX_BYTES", 20*1024*1024),
			VideoMaxBytes:  playgroundUploadEnvInt64("PLAYGROUND_UPLOAD_VIDEO_MAX_BYTES", 200*1024*1024),
			AudioMaxBytes:  playgroundUploadEnvInt64("PLAYGROUND_UPLOAD_AUDIO_MAX_BYTES", 50*1024*1024),
			ImageTTL:       time.Duration(playgroundUploadEnvInt64("PLAYGROUND_UPLOAD_IMAGE_TTL_SECONDS", 24*3600)) * time.Second,
			VideoTTL:       time.Duration(playgroundUploadEnvInt64("PLAYGROUND_UPLOAD_VIDEO_TTL_SECONDS", 12*3600)) * time.Second,
			AudioTTL:       time.Duration(playgroundUploadEnvInt64("PLAYGROUND_UPLOAD_AUDIO_TTL_SECONDS", 24*3600)) * time.Second,
			CleanupEnabled: common.GetEnvOrDefaultBool("PLAYGROUND_UPLOAD_CLEANUP_ENABLED", true),
		}
	})
	return playgroundUploadConfig
}

func InitPlaygroundUploadStorage() error {
	playgroundUploadInitOnce.Do(func() {
		cfg := PlaygroundUploadConfigFromEnv()
		if cfg.AccessKey == "" || cfg.SecretKey == "" {
			playgroundUploadInitErr = errors.New("playground upload S3 credentials are not configured")
			return
		}
		playgroundUploadClient = s3.New(s3.Options{
			Region:       cfg.Region,
			Credentials:  aws.NewCredentialsCache(credentials.NewStaticCredentialsProvider(cfg.AccessKey, cfg.SecretKey, "")),
			BaseEndpoint: aws.String(cfg.Endpoint),
			UsePathStyle: true,
		})
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_, err := playgroundUploadClient.CreateBucket(ctx, &s3.CreateBucketInput{
			Bucket: aws.String(cfg.Bucket),
		})
		if err != nil {
			var exists *types.BucketAlreadyOwnedByYou
			var existsConflict *types.BucketAlreadyExists
			if !errors.As(err, &exists) && !errors.As(err, &existsConflict) {
				playgroundUploadInitErr = err
				return
			}
		}
	})
	return playgroundUploadInitErr
}

func StartPlaygroundUploadCleanupTask() {
	cfg := PlaygroundUploadConfigFromEnv()
	if !cfg.CleanupEnabled {
		return
	}
	go func() {
		cleanupPlaygroundUploads()
		ticker := time.NewTicker(playgroundUploadCleanupInterval)
		defer ticker.Stop()
		for range ticker.C {
			cleanupPlaygroundUploads()
		}
	}()
}

func playgroundUploadClientOrError() (*s3.Client, PlaygroundUploadConfig, error) {
	if err := InitPlaygroundUploadStorage(); err != nil {
		return nil, PlaygroundUploadConfig{}, err
	}
	if playgroundUploadClient == nil {
		return nil, PlaygroundUploadConfig{}, errors.New("playground upload S3 client is not initialized")
	}
	return playgroundUploadClient, PlaygroundUploadConfigFromEnv(), nil
}

func maxBytesForKind(cfg PlaygroundUploadConfig, kind PlaygroundUploadKind) int64 {
	switch kind {
	case PlaygroundUploadImage:
		return cfg.ImageMaxBytes
	case PlaygroundUploadVideo:
		return cfg.VideoMaxBytes
	case PlaygroundUploadAudio:
		return cfg.AudioMaxBytes
	default:
		return 0
	}
}

func ttlForKind(cfg PlaygroundUploadConfig, kind PlaygroundUploadKind) time.Duration {
	switch kind {
	case PlaygroundUploadImage:
		return cfg.ImageTTL
	case PlaygroundUploadVideo:
		return cfg.VideoTTL
	case PlaygroundUploadAudio:
		return cfg.AudioTTL
	default:
		return 0
	}
}

func validateUploadKindAndMime(kind PlaygroundUploadKind, mimeType string) error {
	switch kind {
	case PlaygroundUploadImage:
		switch mimeType {
		case "image/png", "image/jpeg", "image/gif", "image/webp":
			return nil
		}
	case PlaygroundUploadVideo:
		if strings.HasPrefix(mimeType, "video/") {
			return nil
		}
	case PlaygroundUploadAudio:
		if strings.HasPrefix(mimeType, "audio/") {
			return nil
		}
	}
	return fmt.Errorf("unsupported %s upload type: %s", kind, mimeType)
}

func normalizeUploadMime(_ string, data []byte) string {
	return http.DetectContentType(data)
}

func objectExtension(originalName string, mimeType string) string {
	ext := strings.ToLower(filepath.Ext(originalName))
	if ext != "" && len(ext) <= 12 {
		return ext
	}
	extensions, err := mime.ExtensionsByType(mimeType)
	if err == nil && len(extensions) > 0 {
		return extensions[0]
	}
	return ".bin"
}

func UploadPlaygroundFile(input PlaygroundUploadInput) (*PlaygroundUploadResult, error) {
	client, cfg, err := playgroundUploadClientOrError()
	if err != nil {
		return nil, err
	}
	maxBytes := maxBytesForKind(cfg, input.Kind)
	if maxBytes <= 0 {
		return nil, fmt.Errorf("invalid upload kind: %s", input.Kind)
	}
	if input.Size > maxBytes {
		return nil, fmt.Errorf("file too large, max %d MB", maxBytes/1024/1024)
	}
	limitedReader := io.LimitReader(input.Reader, maxBytes+1)
	data, err := io.ReadAll(limitedReader)
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, fmt.Errorf("file too large, max %d MB", maxBytes/1024/1024)
	}
	mimeType := normalizeUploadMime(input.MimeType, data)
	if err := validateUploadKindAndMime(input.Kind, mimeType); err != nil {
		return nil, err
	}
	uploadID := uuid.NewString()
	now := time.Now()
	ttl := ttlForKind(cfg, input.Kind)
	objectKey := path.Join(
		"playground",
		now.Format("20060102"),
		strconv.Itoa(input.UserID),
		uploadID+objectExtension(input.OriginalName, mimeType),
	)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	_, err = client.PutObject(ctx, &s3.PutObjectInput{
		Bucket:        aws.String(cfg.Bucket),
		Key:           aws.String(objectKey),
		Body:          bytes.NewReader(data),
		ContentLength: aws.Int64(int64(len(data))),
		ContentType:   aws.String(mimeType),
	})
	if err != nil {
		return nil, err
	}
	upload := &model.PlaygroundUpload{
		ID:           uploadID,
		UserID:       input.UserID,
		Kind:         string(input.Kind),
		MimeType:     mimeType,
		OriginalName: filepath.Base(input.OriginalName),
		Bucket:       cfg.Bucket,
		ObjectKey:    objectKey,
		Size:         int64(len(data)),
		ExpiresAt:    now.Add(ttl).Unix(),
	}
	if err := model.CreatePlaygroundUpload(upload); err != nil {
		_, _ = client.DeleteObject(context.Background(), &s3.DeleteObjectInput{
			Bucket: aws.String(cfg.Bucket),
			Key:    aws.String(objectKey),
		})
		return nil, err
	}
	return &PlaygroundUploadResult{
		ID:           upload.ID,
		Kind:         upload.Kind,
		MimeType:     upload.MimeType,
		OriginalName: upload.OriginalName,
		Size:         upload.Size,
		ExpiresAt:    upload.ExpiresAt,
	}, nil
}

func GetPlaygroundUploadDataURL(uploadID string, userID int, expectedKind PlaygroundUploadKind) (*PlaygroundUploadData, error) {
	upload, err := getPlayableUpload(uploadID, userID, expectedKind)
	if err != nil {
		return nil, err
	}
	object, err := OpenPlaygroundUploadObject(upload)
	if err != nil {
		return nil, err
	}
	defer object.Reader.Close()
	data, err := io.ReadAll(object.Reader)
	if err != nil {
		return nil, err
	}
	mimeType := object.MimeType
	if mimeType == "" {
		mimeType = http.DetectContentType(data)
	}
	return &PlaygroundUploadData{
		MimeType: mimeType,
		DataURL:  fmt.Sprintf("data:%s;base64,%s", mimeType, base64.StdEncoding.EncodeToString(data)),
	}, nil
}

func GetPlaygroundUploadObject(uploadID string, userID int, expectedKind PlaygroundUploadKind) (*PlaygroundUploadObject, error) {
	upload, err := getPlayableUpload(uploadID, userID, expectedKind)
	if err != nil {
		return nil, err
	}
	return OpenPlaygroundUploadObject(upload)
}

func GetPlaygroundUploadPublicURL(uploadID string, userID int, expectedKind PlaygroundUploadKind) (string, error) {
	upload, err := getPlayableUpload(uploadID, userID, expectedKind)
	if err != nil {
		return "", err
	}
	publicBase := strings.TrimRight(os.Getenv("FRONTEND_BASE_URL"), "/")
	if publicBase == "" {
		return "", errors.New("FRONTEND_BASE_URL is not configured")
	}
	expires := upload.ExpiresAt
	message := fmt.Sprintf("%s:%d:%s:%d", upload.ID, upload.UserID, upload.Kind, expires)
	signature := common.HmacSha256(message, common.CryptoSecret)
	return fmt.Sprintf("%s/pg/uploads/%s/public-content?kind=%s&user_id=%d&expires=%d&signature=%s",
		publicBase,
		upload.ID,
		url.QueryEscape(upload.Kind),
		upload.UserID,
		expires,
		signature,
	), nil
}

func VerifyPlaygroundUploadPublicSignature(uploadID string, userID int, kind PlaygroundUploadKind, expires int64, signature string) bool {
	if uploadID == "" || userID <= 0 || kind == "" || expires <= time.Now().Unix() || signature == "" {
		return false
	}
	message := fmt.Sprintf("%s:%d:%s:%d", uploadID, userID, kind, expires)
	return common.HmacSha256(message, common.CryptoSecret) == signature
}

func GetPublicPlaygroundUploadObject(uploadID string, userID int, kind PlaygroundUploadKind, expires int64, signature string) (*PlaygroundUploadObject, error) {
	if !VerifyPlaygroundUploadPublicSignature(uploadID, userID, kind, expires, signature) {
		return nil, errors.New("invalid upload signature")
	}
	upload, err := getPlayableUpload(uploadID, userID, kind)
	if err != nil {
		return nil, err
	}
	if upload.ExpiresAt != expires {
		return nil, errors.New("invalid upload expiration")
	}
	return OpenPlaygroundUploadObject(upload)
}

func getPlayableUpload(uploadID string, userID int, expectedKind PlaygroundUploadKind) (*model.PlaygroundUpload, error) {
	upload, err := model.GetPlaygroundUploadForUser(uploadID, userID)
	if err != nil {
		return nil, err
	}
	if upload.Kind != string(expectedKind) {
		return nil, fmt.Errorf("upload %s is not a %s", uploadID, expectedKind)
	}
	if upload.ExpiresAt <= time.Now().Unix() {
		return nil, fmt.Errorf("upload %s has expired", uploadID)
	}
	return upload, nil
}

func OpenPlaygroundUploadObject(upload *model.PlaygroundUpload) (*PlaygroundUploadObject, error) {
	client, cfg, err := playgroundUploadClientOrError()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	output, err := client.GetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(cfg.Bucket),
		Key:    aws.String(upload.ObjectKey),
	})
	if err != nil {
		return nil, err
	}
	mimeType := upload.MimeType
	if mimeType == "" && output.ContentType != nil {
		mimeType = *output.ContentType
	}
	return &PlaygroundUploadObject{
		MimeType: mimeType,
		Reader:   output.Body,
	}, nil
}

func cleanupPlaygroundUploads() {
	if playgroundUploadClient == nil {
		if err := InitPlaygroundUploadStorage(); err != nil {
			common.SysError("playground upload cleanup init failed: " + err.Error())
			return
		}
	}
	client, cfg, err := playgroundUploadClientOrError()
	if err != nil {
		common.SysError("playground upload cleanup client failed: " + err.Error())
		return
	}
	for batch := 0; batch < playgroundUploadCleanupMaxBatch; batch++ {
		uploads, err := model.FindExpiredPlaygroundUploads(time.Now().Unix(), playgroundUploadCleanupBatch)
		if err != nil {
			common.SysError("find expired playground uploads failed: " + err.Error())
			return
		}
		if len(uploads) == 0 {
			return
		}
		for _, upload := range uploads {
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			_, deleteErr := client.DeleteObject(ctx, &s3.DeleteObjectInput{
				Bucket: aws.String(cfg.Bucket),
				Key:    aws.String(upload.ObjectKey),
			})
			cancel()
			if deleteErr != nil {
				common.SysError("delete playground upload object failed: " + deleteErr.Error())
				continue
			}
			if err := model.MarkPlaygroundUploadDeleted(upload.ID); err != nil {
				common.SysError("mark playground upload deleted failed: " + err.Error())
			}
		}
		if len(uploads) < playgroundUploadCleanupBatch {
			return
		}
	}
}
