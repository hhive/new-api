/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { useMutation } from '@tanstack/react-query'
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  ImageIcon,
  ImagePlusIcon,
  LoaderCircleIcon,
  Maximize2Icon,
  SparklesIcon,
  WandSparklesIcon,
} from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ModelGroupSelector } from '@/components/model-group-selector'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'

import {
  createImageGeneration,
  getPlaygroundGenerationErrorMessage,
} from '../../api'
import { STORAGE_KEYS } from '../../constants'
import type {
  GroupOption,
  ImageGenerationHistoryItem,
  ImageGenerationItem,
  ModelOption,
  PlaygroundUpload,
} from '../../types'
import {
  calculateImageSize,
  formatImageSize,
  IMAGE_SIZE_MAX_EDGE,
  IMAGE_SIZE_RATIOS,
  normalizeImageSizeValue,
  type ImageSizeTier,
} from '../../lib/image-size'
import { PlaygroundMediaUpload } from '../upload/playground-media-upload'

const IMAGE_QUALITY_OPTIONS = ['auto', 'low', 'medium', 'high'] as const
const IMAGE_SIZE_TIERS: ImageSizeTier[] = ['1K', '2K', '4K']
const MAX_STORED_IMAGE_RESULTS = 100

type PlaygroundImageProps = {
  groups: GroupOption[]
  groupValue: string
  isModelLoading?: boolean
  models: ModelOption[]
  modelValue: string
  onGroupChange: (value: string) => void
  onModelChange: (value: string) => void
}

function getImageSource(item: ImageGenerationItem): string {
  if (item.url) return item.url
  if (item.b64_json) return `data:image/png;base64,${item.b64_json}`
  return ''
}

function downloadUrl(url: string, filename: string) {
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.rel = 'noreferrer'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
}

function createHistoryId(): string {
  if (typeof window !== 'undefined' && window.crypto?.randomUUID) {
    return window.crypto.randomUUID()
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function loadImageHistory(): ImageGenerationHistoryItem[] {
  if (typeof window === 'undefined') return []

  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.IMAGE_RESULTS)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []

    return parsed.filter(
      (item): item is ImageGenerationHistoryItem =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        typeof item.prompt === 'string' &&
        typeof item.model === 'string' &&
        typeof item.created_at === 'number' &&
        Array.isArray(item.data)
    )
  } catch {
    return []
  }
}

function storeImageHistory(history: ImageGenerationHistoryItem[]) {
  if (typeof window === 'undefined') return

  const trimmed = history.slice(0, MAX_STORED_IMAGE_RESULTS)
  try {
    window.localStorage.setItem(
      STORAGE_KEYS.IMAGE_RESULTS,
      JSON.stringify(trimmed)
    )
  } catch {
    try {
      window.localStorage.setItem(
        STORAGE_KEYS.IMAGE_RESULTS,
        JSON.stringify(trimmed.slice(0, 1))
      )
    } catch {
      window.localStorage.removeItem(STORAGE_KEYS.IMAGE_RESULTS)
    }
  }
}

export function PlaygroundImage(props: PlaygroundImageProps) {
  const { t } = useTranslation()
  const [prompt, setPrompt] = useState('')
  const [sizeMode, setSizeMode] = useState<'preset' | 'custom'>('preset')
  const [sizeTier, setSizeTier] = useState<ImageSizeTier>('1K')
  const [ratio, setRatio] = useState<string>('1:1')
  const [customWidth, setCustomWidth] = useState<string>('1024')
  const [customHeight, setCustomHeight] = useState<string>('1024')
  const [quality, setQuality] = useState<string>('auto')
  const [previewImageIndex, setPreviewImageIndex] = useState<number | null>(
    null
  )
  const [history, setHistory] = useState<ImageGenerationHistoryItem[]>(
    loadImageHistory
  )
  const [referenceImages, setReferenceImages] = useState<PlaygroundUpload[]>([])

  const resolvedSize = useMemo(() => {
    if (sizeMode === 'preset') {
      return calculateImageSize(sizeTier, ratio)
    }
    return normalizeImageSizeValue(Number(customWidth), Number(customHeight))
  }, [customHeight, customWidth, ratio, sizeMode, sizeTier])

  const sizeValue = resolvedSize
    ? formatImageSize(resolvedSize.width, resolvedSize.height)
    : ''

  const createMutation = useMutation({
    mutationFn: createImageGeneration,
    onError: (error) => {
      toast.error(t(getPlaygroundGenerationErrorMessage(error)))
    },
    onSuccess: (response) => {
      const data = response.data ?? []
      if (data.length > 0) {
        setHistory((current) => {
          const next = [
            {
              id: createHistoryId(),
              prompt: prompt.trim(),
              model: props.modelValue,
              group: props.groupValue,
              size: sizeValue,
              quality,
              created_at: Date.now(),
              data,
            },
            ...current,
          ].slice(0, MAX_STORED_IMAGE_RESULTS)

          storeImageHistory(next)
          return next
        })
      }
      toast.success(t('Image generated'))
    },
  })
  const canSubmit =
    prompt.trim().length > 0 &&
    props.modelValue &&
    Boolean(sizeValue) &&
    !createMutation.isPending
  const imageResults = useMemo(
    () =>
      history
        .flatMap((historyItem) =>
          historyItem.data.map((item, index) => ({
            historyItem,
            item,
            key: `${historyItem.id}-${index}`,
            src: getImageSource(item),
          }))
        )
        .filter((item) => item.src),
    [history]
  )
  const previewImage =
    previewImageIndex === null ? null : imageResults[previewImageIndex]
  const canPreviewPrevious =
    previewImageIndex !== null && imageResults.length > 1
  const canPreviewNext = canPreviewPrevious

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSubmit) return

    createMutation.mutate({
      model: props.modelValue,
      group: props.groupValue,
      prompt: prompt.trim(),
      size: sizeValue,
      quality,
      n: 1,
      image_upload_ids: referenceImages.map((item) => item.id),
    })
  }

  return (
    <div className='min-h-0 flex-1 overflow-y-auto px-4 py-6 md:px-6'>
      <div className='mx-auto flex w-full max-w-5xl flex-col items-center gap-6'>
        <div className='flex flex-col items-center gap-3 text-center'>
          <div className='border-primary/20 bg-primary/10 text-primary flex size-14 items-center justify-center rounded-2xl border shadow-sm'>
            <ImageIcon className='size-7' />
          </div>
          <div>
            <h2 className='text-2xl font-semibold tracking-normal md:text-4xl'>
              {t('Image Studio')}
            </h2>
            <p className='text-muted-foreground mt-2 text-sm'>
              {t('Create images with your New API models')}
            </p>
          </div>
        </div>

        <form
          className='border-border/70 bg-background/95 w-full rounded-2xl border p-3 shadow-sm md:p-5'
          onSubmit={handleSubmit}
        >
          <div className='flex flex-col gap-4'>
            <div className='flex items-start gap-3'>
              <div className='bg-muted text-muted-foreground mt-1 flex size-10 shrink-0 items-center justify-center rounded-xl border'>
                <SparklesIcon className='size-5' />
              </div>
              <Textarea
                className='min-h-28 resize-none border-0 bg-transparent px-0 text-base shadow-none focus-visible:ring-0 md:text-lg'
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                placeholder={t('Describe the image you want to create')}
              />
            </div>

            <div className='grid gap-3 rounded-xl border bg-muted/20 p-3'>
              <div className='flex flex-col gap-3 md:flex-row md:items-center md:justify-between'>
                <div className='flex items-center gap-2 text-sm font-medium'>
                  <ImageIcon className='text-muted-foreground size-4' />
                  {t('Image size')}
                </div>
                <div className='bg-muted inline-flex w-fit rounded-xl p-1'>
                  <Button
                    size='sm'
                    type='button'
                    variant={sizeMode === 'preset' ? 'default' : 'ghost'}
                    onClick={() => setSizeMode('preset')}
                  >
                    {t('By ratio')}
                  </Button>
                  <Button
                    size='sm'
                    type='button'
                    variant={sizeMode === 'custom' ? 'default' : 'ghost'}
                    onClick={() => setSizeMode('custom')}
                  >
                    {t('Custom size')}
                  </Button>
                </div>
              </div>

              {sizeMode === 'preset' ? (
                <div className='grid gap-3 md:grid-cols-[auto_1fr]'>
                  <div className='flex flex-wrap gap-2'>
                    {IMAGE_SIZE_TIERS.map((tier) => (
                      <Button
                        key={tier}
                        size='sm'
                        type='button'
                        variant={sizeTier === tier ? 'default' : 'outline'}
                        onClick={() => setSizeTier(tier)}
                      >
                        {tier}
                      </Button>
                    ))}
                  </div>
                  <div className='flex flex-wrap gap-2'>
                    {IMAGE_SIZE_RATIOS.map((item) => (
                      <Button
                        key={item.value}
                        size='sm'
                        type='button'
                        variant={ratio === item.value ? 'default' : 'outline'}
                        onClick={() => setRatio(item.value)}
                      >
                        {item.label}
                      </Button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className='flex flex-col gap-3 sm:flex-row sm:items-end'>
                  <label className='grid gap-1 text-xs font-medium'>
                    {t('Width')}
                    <input
                      className='border-input bg-background h-10 w-full rounded-xl border px-3 text-sm shadow-sm sm:w-32'
                      inputMode='numeric'
                      max={IMAGE_SIZE_MAX_EDGE}
                      min={16}
                      type='number'
                      value={customWidth}
                      onChange={(event) => setCustomWidth(event.target.value)}
                    />
                  </label>
                  <label className='grid gap-1 text-xs font-medium'>
                    {t('Height')}
                    <input
                      className='border-input bg-background h-10 w-full rounded-xl border px-3 text-sm shadow-sm sm:w-32'
                      inputMode='numeric'
                      max={IMAGE_SIZE_MAX_EDGE}
                      min={16}
                      type='number'
                      value={customHeight}
                      onChange={(event) => setCustomHeight(event.target.value)}
                    />
                  </label>
                </div>
              )}

              <div className='text-muted-foreground flex flex-wrap items-center gap-2 text-xs'>
                <span>{t('Output size')}</span>
                <span className='bg-background rounded-lg border px-2 py-1 font-mono text-foreground'>
                  {sizeValue || t('Invalid size')}
                </span>
                <span>{t('Maximum edge is {{count}}px', { count: IMAGE_SIZE_MAX_EDGE })}</span>
              </div>
            </div>

            <div className='grid gap-2 md:grid-cols-2'>
              <PlaygroundMediaUpload
                description={t('PNG, JPG or WebP, up to {{count}} MB', {
                  count: 20,
                })}
                kind='image'
                label={t('Reference images')}
                maxFiles={4}
                maxSizeMB={20}
                uploads={referenceImages}
                onChange={setReferenceImages}
              />
              <div className='bg-muted/20 text-muted-foreground hidden min-h-20 items-center justify-center rounded-xl border border-dashed text-xs md:flex'>
                <ImagePlusIcon className='mr-2 size-4' />
                {t('Uploaded references are removed automatically')}
              </div>
            </div>

            <div className='border-border/60 flex flex-col gap-3 border-t pt-4 lg:flex-row lg:items-center lg:justify-between'>
              <div className='min-w-0 flex-1'>
                <ModelGroupSelector
                  selectedModel={props.modelValue}
                  models={props.models}
                  onModelChange={props.onModelChange}
                  selectedGroup={props.groupValue}
                  groups={props.groups}
                  onGroupChange={props.onGroupChange}
                  disabled={props.isModelLoading}
                />
              </div>

              <div className='flex flex-wrap items-center gap-2'>
                <Select value={quality} onValueChange={setQuality}>
                  <SelectTrigger className='h-10 w-[118px] rounded-xl'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {IMAGE_QUALITY_OPTIONS.map((option) => (
                        <SelectItem key={option} value={option}>
                          {t(option)}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <Button disabled={!canSubmit} type='submit'>
                  {createMutation.isPending ? (
                    <LoaderCircleIcon className='size-4 animate-spin' />
                  ) : (
                    <WandSparklesIcon className='size-4' />
                  )}
                  {createMutation.isPending
                    ? t('Generating...')
                    : t('Generate image')}
                </Button>
              </div>
            </div>
          </div>
        </form>

        <section className='w-full'>
          {imageResults.length > 0 ? (
            <div className='grid gap-4 md:grid-cols-2'>
              {imageResults.map(({ historyItem, item, key, src }, index) => (
                <figure
                  className='bg-muted/30 overflow-hidden rounded-xl border'
                  key={key}
                >
                  <div className='bg-background aspect-square'>
                    <img
                      alt={item.revised_prompt || historyItem.prompt}
                      className='size-full object-contain'
                      src={src}
                    />
                  </div>
                  <figcaption className='flex items-center justify-between gap-2 border-t p-2'>
                    <div className='text-muted-foreground min-w-0 truncate text-xs'>
                      {historyItem.size || t('Image')}
                    </div>
                    <div className='flex shrink-0 items-center gap-1'>
                      <Button
                        aria-label={t('View full screen')}
                        size='icon-sm'
                        type='button'
                        variant='ghost'
                        onClick={() => setPreviewImageIndex(index)}
                      >
                        <Maximize2Icon className='size-4' />
                      </Button>
                      <Button
                        aria-label={t('Download image')}
                        size='icon-sm'
                        type='button'
                        variant='ghost'
                        onClick={() => downloadUrl(src, `${historyItem.id}.png`)}
                      >
                        <DownloadIcon className='size-4' />
                      </Button>
                    </div>
                  </figcaption>
                </figure>
              ))}
            </div>
          ) : (
            <div className='text-muted-foreground flex h-52 items-center justify-center rounded-xl border text-sm'>
              {t('Generated images will appear here')}
            </div>
          )}
        </section>
      </div>
      <Dialog
        open={previewImageIndex !== null}
        onOpenChange={(open) => {
          if (!open) setPreviewImageIndex(null)
        }}
      >
        <DialogContent className='flex h-[92vh] max-h-[92vh] max-w-[96vw] overflow-hidden bg-black p-2 text-white sm:max-w-[96vw]'>
          <DialogTitle className='sr-only'>{t('Image preview')}</DialogTitle>
          {previewImage ? (
            <div className='relative flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden'>
              <img
                alt={
                  previewImage.item.revised_prompt ||
                  previewImage.historyItem.prompt
                }
                className='max-h-full max-w-full object-contain'
                src={previewImage.src}
              />
              <div className='absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/70 px-3 py-1 text-xs text-white'>
                {(previewImageIndex ?? 0) + 1} / {imageResults.length}
              </div>
              {canPreviewPrevious ? (
                <Button
                  aria-label={t('Previous image')}
                  className='absolute top-1/2 left-3 -translate-y-1/2 rounded-full bg-black/70 text-white hover:bg-black/80'
                  size='icon'
                  type='button'
                  variant='ghost'
                  onClick={() =>
                    setPreviewImageIndex((current) =>
                      current === null
                        ? 0
                        : (current - 1 + imageResults.length) %
                          imageResults.length
                    )
                  }
                >
                  <ChevronLeftIcon className='size-5' />
                </Button>
              ) : null}
              {canPreviewNext ? (
                <Button
                  aria-label={t('Next image')}
                  className='absolute top-1/2 right-3 -translate-y-1/2 rounded-full bg-black/70 text-white hover:bg-black/80'
                  size='icon'
                  type='button'
                  variant='ghost'
                  onClick={() =>
                    setPreviewImageIndex((current) =>
                      current === null
                        ? 0
                        : (current + 1) % imageResults.length
                    )
                  }
                >
                  <ChevronRightIcon className='size-5' />
                </Button>
              ) : null}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  )
}
