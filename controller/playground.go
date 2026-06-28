package controller

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/dto"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/types"

	"github.com/gin-gonic/gin"
)

type playgroundUploadRequest struct {
	Kind string `form:"kind"`
}

type playgroundMediaUploadPayload struct {
	ImageUploadIDs []string `json:"image_upload_ids,omitempty"`
	VideoUploadIDs []string `json:"video_upload_ids,omitempty"`
	AudioUploadIDs []string `json:"audio_upload_ids,omitempty"`
}

var playgroundImageSizePattern = regexp.MustCompile(`^\s*(\d+)\s*[xX×]\s*(\d+)\s*$`)

func setupPlaygroundTokenContext(c *gin.Context, relayInfo *relaycommon.RelayInfo) *types.NewAPIError {
	useAccessToken := c.GetBool("use_access_token")
	if useAccessToken {
		return types.NewError(errors.New("暂不支持使用 access token"), types.ErrorCodeAccessDenied, types.ErrOptionWithSkipRetry())
	}

	userId := c.GetInt("id")

	// Write user context to ensure acceptUnsetRatio is available.
	userCache, err := model.GetUserCache(userId)
	if err != nil {
		return types.NewError(err, types.ErrorCodeQueryDataError, types.ErrOptionWithSkipRetry())
	}
	userCache.WriteContext(c)

	playgroundRequest := &dto.PlayGroundRequest{}
	if err := common.UnmarshalBodyReusable(c, playgroundRequest); err == nil && playgroundRequest.Group != "" {
		usingGroup := strings.TrimSpace(playgroundRequest.Group)
		if !service.GroupInUserUsableGroups(userCache.Group, usingGroup) && usingGroup != userCache.Group {
			return types.NewError(errors.New("无权访问 "+usingGroup+" 分组"), types.ErrorCodeAccessDenied, types.ErrOptionWithSkipRetry())
		}
		relayInfo.UsingGroup = usingGroup
		relayInfo.TokenGroup = usingGroup
		common.SetContextKey(c, constant.ContextKeyUsingGroup, usingGroup)
		common.SetContextKey(c, constant.ContextKeyTokenGroup, usingGroup)
	}

	tempToken := &model.Token{
		UserId: userId,
		Name:   fmt.Sprintf("playground-%s", relayInfo.UsingGroup),
		Group:  relayInfo.UsingGroup,
	}
	if err := middleware.SetupContextForToken(c, tempToken); err != nil {
		return types.NewError(err, types.ErrorCodeAccessDenied, types.ErrOptionWithSkipRetry())
	}
	return nil
}

func Playground(c *gin.Context) {
	var newAPIError *types.NewAPIError

	defer func() {
		if newAPIError != nil {
			c.JSON(newAPIError.StatusCode, gin.H{
				"error": newAPIError.ToOpenAIError(),
			})
		}
	}()

	relayInfo, err := relaycommon.GenRelayInfo(c, types.RelayFormatOpenAI, nil, nil)
	if err != nil {
		newAPIError = types.NewError(err, types.ErrorCodeInvalidRequest, types.ErrOptionWithSkipRetry())
		return
	}

	if newAPIError = setupPlaygroundTokenContext(c, relayInfo); newAPIError != nil {
		return
	}

	Relay(c, types.RelayFormatOpenAI)
}

func PlaygroundVideoSubmit(c *gin.Context) {
	playgroundRelayTask(c, http.MethodPost, "/v1/videos", relayconstant.RelayModeVideoSubmit, RelayTask)
}

func PlaygroundVideoFetch(c *gin.Context) {
	taskID := c.Param("task_id")
	playgroundRelayTask(c, http.MethodGet, "/v1/videos/"+taskID, relayconstant.RelayModeVideoFetchByID, RelayTaskFetch)
}

func PlaygroundVideoContent(c *gin.Context) {
	VideoProxy(c)
}

func PlaygroundImageGenerate(c *gin.Context) {
	playgroundRelay(c, http.MethodPost, "/v1/images/generations", types.RelayFormatOpenAIImage)
}

func PlaygroundUpload(c *gin.Context) {
	var req playgroundUploadRequest
	if err := c.ShouldBind(&req); err != nil {
		common.ApiErrorMsg(c, "上传参数有误")
		return
	}
	kind := service.PlaygroundUploadKind(strings.TrimSpace(req.Kind))
	file, header, err := c.Request.FormFile("file")
	if err != nil {
		common.ApiErrorMsg(c, "请选择要上传的文件")
		return
	}
	defer file.Close()

	result, err := service.UploadPlaygroundFile(service.PlaygroundUploadInput{
		UserID:       c.GetInt("id"),
		Kind:         kind,
		OriginalName: header.Filename,
		MimeType:     header.Header.Get("Content-Type"),
		Reader:       file,
		Size:         header.Size,
	})
	if err != nil {
		common.ApiErrorMsg(c, err.Error())
		return
	}
	common.ApiSuccess(c, result)
}

func PlaygroundUploadContent(c *gin.Context) {
	kind := service.PlaygroundUploadKind(strings.TrimSpace(c.Query("kind")))
	if kind == "" {
		common.ApiErrorMsg(c, "缺少文件类型")
		return
	}
	object, err := service.GetPlaygroundUploadObject(c.Param("upload_id"), c.GetInt("id"), kind)
	if err != nil {
		common.ApiErrorMsg(c, err.Error())
		return
	}
	defer object.Reader.Close()
	c.Header("X-Content-Type-Options", "nosniff")
	c.DataFromReader(http.StatusOK, -1, object.MimeType, object.Reader, nil)
}

func PlaygroundUploadPublicContent(c *gin.Context) {
	kind := service.PlaygroundUploadKind(strings.TrimSpace(c.Query("kind")))
	userID, err := strconv.Atoi(c.Query("user_id"))
	if err != nil {
		c.JSON(http.StatusForbidden, gin.H{"message": "invalid upload user"})
		return
	}
	expires, err := strconv.ParseInt(c.Query("expires"), 10, 64)
	if err != nil {
		c.JSON(http.StatusForbidden, gin.H{"message": "invalid upload expiration"})
		return
	}
	object, err := service.GetPublicPlaygroundUploadObject(c.Param("upload_id"), userID, kind, expires, c.Query("signature"))
	if err != nil {
		c.JSON(http.StatusForbidden, gin.H{"message": err.Error()})
		return
	}
	defer object.Reader.Close()
	c.Header("X-Content-Type-Options", "nosniff")
	c.DataFromReader(http.StatusOK, -1, object.MimeType, object.Reader, nil)
}

func PlaygroundResolveImageUploads(c *gin.Context) {
	if err := validatePlaygroundImageSize(c); err != nil {
		common.ApiErrorMsg(c, err.Error())
		c.Abort()
		return
	}
	if err := resolvePlaygroundUploadsInBody(c); err != nil {
		common.ApiErrorMsg(c, err.Error())
		c.Abort()
		return
	}
	c.Next()
}

func PlaygroundResolveVideoUploads(c *gin.Context) {
	if err := resolvePlaygroundUploadsInBody(c); err != nil {
		common.ApiErrorMsg(c, err.Error())
		c.Abort()
		return
	}
	c.Next()
}

func validatePlaygroundImageSize(c *gin.Context) error {
	body, err := io.ReadAll(c.Request.Body)
	if err != nil {
		return err
	}
	_ = c.Request.Body.Close()
	defer func() {
		c.Request.Body = io.NopCloser(bytes.NewReader(body))
	}()
	if len(bytes.TrimSpace(body)) == 0 {
		return nil
	}
	var payload struct {
		Size string `json:"size"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return err
	}
	if strings.TrimSpace(payload.Size) == "" || payload.Size == "auto" {
		return nil
	}
	match := playgroundImageSizePattern.FindStringSubmatch(payload.Size)
	if match == nil {
		return fmt.Errorf("图片尺寸格式无效")
	}
	width, _ := strconv.Atoi(match[1])
	height, _ := strconv.Atoi(match[2])
	if width <= 0 || height <= 0 {
		return fmt.Errorf("图片尺寸必须大于 0")
	}
	if width > 4096 || height > 4096 {
		return fmt.Errorf("图片尺寸不能超过 4096px")
	}
	return nil
}

func resolvePlaygroundUploadsInBody(c *gin.Context) error {
	body, err := io.ReadAll(c.Request.Body)
	if err != nil {
		return err
	}
	_ = c.Request.Body.Close()
	if len(bytes.TrimSpace(body)) == 0 {
		c.Request.Body = io.NopCloser(bytes.NewReader(body))
		return nil
	}
	var payload map[string]interface{}
	if err := json.Unmarshal(body, &payload); err != nil {
		c.Request.Body = io.NopCloser(bytes.NewReader(body))
		return err
	}
	var mediaPayload playgroundMediaUploadPayload
	if err := json.Unmarshal(body, &mediaPayload); err != nil {
		c.Request.Body = io.NopCloser(bytes.NewReader(body))
		return err
	}
	userID := c.GetInt("id")
	if len(mediaPayload.ImageUploadIDs) > 0 {
		values, err := playgroundUploadIDsToDataURLs(mediaPayload.ImageUploadIDs, userID, service.PlaygroundUploadImage)
		if err != nil {
			return err
		}
		payload["images"] = values
		if len(values) == 1 {
			payload["image"] = values[0]
			payload["image_url"] = values[0]
			payload["input_reference"] = values[0]
		}
	}
	if len(mediaPayload.VideoUploadIDs) > 0 {
		values, err := playgroundUploadIDsToPublicURLs(mediaPayload.VideoUploadIDs, userID, service.PlaygroundUploadVideo)
		if err != nil {
			return err
		}
		payload["videos"] = values
		if len(values) == 1 {
			payload["video_url"] = values[0]
		}
	}
	if len(mediaPayload.AudioUploadIDs) > 0 {
		values, err := playgroundUploadIDsToPublicURLs(mediaPayload.AudioUploadIDs, userID, service.PlaygroundUploadAudio)
		if err != nil {
			return err
		}
		payload["audios"] = values
		if len(values) == 1 {
			payload["audio_url"] = values[0]
		}
	}
	delete(payload, "image_upload_ids")
	delete(payload, "video_upload_ids")
	delete(payload, "audio_upload_ids")
	nextBody, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	c.Request.Body = io.NopCloser(bytes.NewReader(nextBody))
	c.Request.ContentLength = int64(len(nextBody))
	c.Request.Header.Set("Content-Type", "application/json")
	return nil
}

func playgroundUploadIDsToPublicURLs(uploadIDs []string, userID int, kind service.PlaygroundUploadKind) ([]string, error) {
	values := make([]string, 0, len(uploadIDs))
	for _, uploadID := range uploadIDs {
		uploadID = strings.TrimSpace(uploadID)
		if uploadID == "" {
			continue
		}
		value, err := service.GetPlaygroundUploadPublicURL(uploadID, userID, kind)
		if err != nil {
			return nil, err
		}
		values = append(values, value)
	}
	return values, nil
}

func playgroundUploadIDsToDataURLs(uploadIDs []string, userID int, kind service.PlaygroundUploadKind) ([]string, error) {
	values := make([]string, 0, len(uploadIDs))
	for _, uploadID := range uploadIDs {
		uploadID = strings.TrimSpace(uploadID)
		if uploadID == "" {
			continue
		}
		data, err := service.GetPlaygroundUploadDataURL(uploadID, userID, kind)
		if err != nil {
			return nil, err
		}
		values = append(values, data.DataURL)
	}
	return values, nil
}

func playgroundRelay(c *gin.Context, method string, path string, relayFormat types.RelayFormat) {
	originalPath := c.Request.URL.Path
	originalRawPath := c.Request.URL.RawPath
	originalRequestURI := c.Request.RequestURI
	originalMethod := c.Request.Method
	defer func() {
		c.Request.URL.Path = originalPath
		c.Request.URL.RawPath = originalRawPath
		c.Request.RequestURI = originalRequestURI
		c.Request.Method = originalMethod
	}()

	c.Request.Method = method
	common.SetContextKey(c, constant.ContextKeyIsPlayground, true)
	c.Request.URL.Path = path
	c.Request.URL.RawPath = ""
	if c.Request.URL.RawQuery == "" {
		c.Request.RequestURI = path
	} else {
		c.Request.RequestURI = path + "?" + c.Request.URL.RawQuery
	}

	relayInfo, err := relaycommon.GenRelayInfo(c, relayFormat, nil, nil)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": gin.H{
				"message": err.Error(),
				"type":    "server_error",
			},
		})
		return
	}

	if newAPIError := setupPlaygroundTokenContext(c, relayInfo); newAPIError != nil {
		c.JSON(newAPIError.StatusCode, gin.H{
			"error": newAPIError.ToOpenAIError(),
		})
		return
	}

	Relay(c, relayFormat)
}

func playgroundRelayTask(c *gin.Context, method string, path string, relayMode int, handler func(*gin.Context)) {
	originalPath := c.Request.URL.Path
	originalRawPath := c.Request.URL.RawPath
	originalRequestURI := c.Request.RequestURI
	originalMethod := c.Request.Method
	defer func() {
		c.Request.URL.Path = originalPath
		c.Request.URL.RawPath = originalRawPath
		c.Request.RequestURI = originalRequestURI
		c.Request.Method = originalMethod
	}()

	c.Request.Method = method
	common.SetContextKey(c, constant.ContextKeyIsPlayground, true)
	c.Request.URL.Path = path
	c.Request.URL.RawPath = ""
	if c.Request.URL.RawQuery == "" {
		c.Request.RequestURI = path
	} else {
		c.Request.RequestURI = path + "?" + c.Request.URL.RawQuery
	}
	c.Set("relay_mode", relayMode)

	relayInfo, err := relaycommon.GenRelayInfo(c, types.RelayFormatTask, nil, nil)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": gin.H{
				"message": err.Error(),
				"type":    "server_error",
			},
		})
		return
	}

	if newAPIError := setupPlaygroundTokenContext(c, relayInfo); newAPIError != nil {
		c.JSON(newAPIError.StatusCode, gin.H{
			"error": newAPIError.ToOpenAIError(),
		})
		return
	}

	handler(c)
}
