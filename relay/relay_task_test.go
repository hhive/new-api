package relay

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestIsOpenAIVideoRequestURIIncludesPlaygroundVideoFetch(t *testing.T) {
	require.True(t, isOpenAIVideoRequestURI("/v1/videos/task-123"))
	require.True(t, isOpenAIVideoRequestURI("/v1/videos/task-123?foo=bar"))
	require.True(t, isOpenAIVideoRequestURI("/pg/videos/task-123"))
	require.True(t, isOpenAIVideoRequestURI("/pg/videos/task-123?foo=bar"))
	require.False(t, isOpenAIVideoRequestURI("/v1/video/generations/task-123"))
	require.False(t, isOpenAIVideoRequestURI("/pg/uploads/task-123/content"))
}
