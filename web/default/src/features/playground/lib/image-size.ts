const SIZE_MULTIPLE = 16
export const IMAGE_SIZE_MAX_EDGE = 4096

export type ImageSizeTier = '1K' | '2K' | '4K'

export const IMAGE_SIZE_RATIOS = [
  { label: '1:1', value: '1:1' },
  { label: '3:2', value: '3:2' },
  { label: '2:3', value: '2:3' },
  { label: '16:9', value: '16:9' },
  { label: '9:16', value: '9:16' },
  { label: '4:3', value: '4:3' },
  { label: '3:4', value: '3:4' },
] as const

function roundToMultiple(value: number) {
  return Math.max(SIZE_MULTIPLE, Math.round(value / SIZE_MULTIPLE) * SIZE_MULTIPLE)
}

function clampToMaxEdge(width: number, height: number) {
  const maxEdge = Math.max(width, height)
  if (maxEdge <= IMAGE_SIZE_MAX_EDGE) return { width, height }
  const scale = IMAGE_SIZE_MAX_EDGE / maxEdge
  return {
    width: roundToMultiple(width * scale),
    height: roundToMultiple(height * scale),
  }
}

export function parseImageRatio(ratio: string) {
  const match = ratio.match(/^\s*(\d+(?:\.\d+)?)\s*[:xX×]\s*(\d+(?:\.\d+)?)\s*$/)
  if (!match) return null
  const width = Number(match[1])
  const height = Number(match[2])
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null
  }
  return { width, height }
}

export function normalizeImageSizeValue(width: number, height: number) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null
  }
  return clampToMaxEdge(roundToMultiple(width), roundToMultiple(height))
}

export function calculateImageSize(tier: ImageSizeTier, ratio: string) {
  const parsed = parseImageRatio(ratio)
  if (!parsed) return null
  let base = 4096
  if (tier === '1K') {
    base = 1024
  } else if (tier === '2K') {
    base = 2048
  }
  const { width: ratioWidth, height: ratioHeight } = parsed
  const width =
    ratioWidth >= ratioHeight
      ? base
      : roundToMultiple((base * ratioWidth) / ratioHeight)
  const height =
    ratioHeight >= ratioWidth
      ? base
      : roundToMultiple((base * ratioHeight) / ratioWidth)
  return clampToMaxEdge(width, height)
}

export function formatImageSize(width: number, height: number) {
  return `${width}x${height}`
}
