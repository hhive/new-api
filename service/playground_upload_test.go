package service

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestPlaygroundUploadMimeValidationRejectsScriptableImages(t *testing.T) {
	svg := []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`)

	mimeType := normalizeUploadMime("image/svg+xml", svg)

	require.Equal(t, "text/plain; charset=utf-8", mimeType)
	require.Error(t, validateUploadKindAndMime(PlaygroundUploadImage, mimeType))
}

func TestPlaygroundUploadMimeValidationDoesNotTrustClientContentType(t *testing.T) {
	mimeType := normalizeUploadMime("image/png", []byte("not an image"))

	require.Equal(t, "text/plain; charset=utf-8", mimeType)
	require.Error(t, validateUploadKindAndMime(PlaygroundUploadImage, mimeType))
}

func TestPlaygroundUploadMimeValidationAllowsSafeImages(t *testing.T) {
	png := []byte{
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
		0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
		0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
		0xde,
	}
	jpeg := []byte{
		0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
		0x49, 0x46, 0x00, 0x01,
	}

	require.NoError(t, validateUploadKindAndMime(PlaygroundUploadImage, normalizeUploadMime("", png)))
	require.NoError(t, validateUploadKindAndMime(PlaygroundUploadImage, normalizeUploadMime("", jpeg)))
}

func TestPlaygroundUploadMimeValidationUsesDetectedAudioType(t *testing.T) {
	wav := []byte{
		0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00,
		0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20,
	}

	require.NoError(t, validateUploadKindAndMime(PlaygroundUploadAudio, normalizeUploadMime("text/plain", wav)))
}
