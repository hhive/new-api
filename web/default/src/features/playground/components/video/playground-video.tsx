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
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ClipboardIcon,
  DownloadIcon,
  FilmIcon,
  LoaderCircleIcon,
  Maximize2Icon,
  PlayIcon,
  RefreshCwIcon,
  Trash2Icon,
  VideoIcon,
  WandSparklesIcon,
} from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ModelGroupSelector } from '@/components/model-group-selector'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Progress } from '@/components/ui/progress'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard'

import {
  createVideoTask,
  getPlaygroundGenerationErrorMessage,
  getVideoTask,
  getVideoTaskContentUrl,
} from '../../api'
import { STORAGE_KEYS } from '../../constants'
import type {
  GroupOption,
  ModelOption,
  PlaygroundUpload,
  VideoGenerationRequest,
  VideoTask,
  VideoTaskStatus,
} from '../../types'
import { PlaygroundMediaUpload } from '../upload/playground-media-upload'

const ASPECT_RATIO_OPTIONS = ['16:9', '9:16', '1:1', '4:3', '3:4'] as const
const DURATION_OPTIONS = [5, 10, 15] as const
const QUALITY_OPTIONS = ['standard', 'high'] as const
const MAX_STORED_VIDEO_TASKS = 20
const MAX_REFERENCE_VIDEOS = 3

type PlaygroundVideoProps = {
  groups: GroupOption[]
  groupValue: string
  isModelLoading?: boolean
  models: ModelOption[]
  modelValue: string
  onGroupChange: (value: string) => void
  onModelChange: (value: string) => void
}

function normalizeProgress(task: VideoTask): number {
  if (typeof task.progress !== 'number' || Number.isNaN(task.progress)) {
    if (task.status === 'completed') return 100
    return 0
  }

  if (task.progress <= 1) {
    return Math.round(task.progress * 100)
  }

  return Math.max(0, Math.min(100, Math.round(task.progress)))
}

function getStatusVariant(status: VideoTaskStatus) {
  if (status === 'completed') return 'default'
  if (status === 'failed') return 'destructive'
  if (status === 'queued' || status === 'in_progress') return 'secondary'
  return 'outline'
}

function hasActiveTask(tasks: VideoTask[] | undefined): boolean {
  return Boolean(
    tasks?.some(
      (task) => task.status === 'queued' || task.status === 'in_progress'
    )
  )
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

function getStoredTaskIds(): string[] {
  if (typeof window === 'undefined') return []

  try {
    const value = window.localStorage.getItem(STORAGE_KEYS.VIDEO_TASK_IDS)
    if (!value) return []
    const parsed = JSON.parse(value)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string')
  } catch {
    return []
  }
}

function storeTaskIds(taskIds: string[]) {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(
    STORAGE_KEYS.VIDEO_TASK_IDS,
    JSON.stringify([...new Set(taskIds)].slice(0, MAX_STORED_VIDEO_TASKS))
  )
}

function loadVideoTasks(): VideoTask[] {
  if (typeof window === 'undefined') return []

  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.VIDEO_TASKS)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []

    return parsed.filter(
      (item): item is VideoTask =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof item.task_id === 'string' &&
        typeof item.model === 'string' &&
        typeof item.status === 'string'
    )
  } catch {
    return []
  }
}

function storeVideoTasks(tasks: VideoTask[]) {
  if (typeof window === 'undefined') return

  window.localStorage.setItem(
    STORAGE_KEYS.VIDEO_TASKS,
    JSON.stringify(tasks.slice(0, MAX_STORED_VIDEO_TASKS))
  )
}

function mergeVideoTasks(current: VideoTask[], incoming: VideoTask[]) {
  const taskMap = new Map<string, VideoTask>()

  for (const task of current) {
    taskMap.set(task.task_id, task)
  }
  for (const task of incoming) {
    taskMap.set(task.task_id, {
      ...taskMap.get(task.task_id),
      ...task,
    })
  }

  return [...taskMap.values()]
    .sort((a, b) => {
      const left = Date.parse(a.created_at ?? a.updated_at ?? '')
      const right = Date.parse(b.created_at ?? b.updated_at ?? '')
      return (Number.isNaN(right) ? 0 : right) - (Number.isNaN(left) ? 0 : left)
    })
    .slice(0, MAX_STORED_VIDEO_TASKS)
}

function buildVideoPayload(
  model: string,
  group: string,
  prompt: string,
  aspectRatio: string,
  duration: number,
  quality: string,
  referenceImages: PlaygroundUpload[],
  referenceVideos: PlaygroundUpload[],
  referenceAudios: PlaygroundUpload[]
): VideoGenerationRequest {
  const payload: VideoGenerationRequest = {
    model,
    group,
    prompt,
    aspect_ratio: aspectRatio,
    duration,
    seconds: String(duration),
    quality,
  }

  if (referenceImages.length > 0) {
    payload.image_upload_ids = referenceImages.map((item) => item.id)
  }
  if (referenceVideos.length > 0) {
    payload.video_upload_ids = referenceVideos.map((item) => item.id)
  }
  if (referenceAudios.length > 0) {
    payload.audio_upload_ids = referenceAudios.map((item) => item.id)
  }

  return payload
}

function VideoTaskCard(props: {
  task: VideoTask
  onCopy: (taskId: string) => void
  onDelete: (taskId: string) => void
  onPreview: (task: VideoTask) => void
}) {
  const { t } = useTranslation()
  const progress = normalizeProgress(props.task)
  const canPlay = props.task.status === 'completed'
  const modelSummary = [
    props.task.model,
    props.task.aspect_ratio,
    props.task.duration ? `${props.task.duration}s` : null,
    props.task.quality,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <article className='border-border/70 bg-background overflow-hidden rounded-xl border shadow-sm'>
      <div className='bg-muted/30 aspect-video border-b'>
        {canPlay ? (
          <video
            className='size-full bg-black object-contain'
            controls
            preload='metadata'
            src={getVideoTaskContentUrl(props.task.task_id)}
          />
        ) : (
          <div className='text-muted-foreground flex size-full flex-col items-center justify-center gap-2 text-xs'>
            <PlayIcon className='size-5' />
            <span>
              {t('Video preview will appear when the task completes')}
            </span>
          </div>
        )}
      </div>

      <div className='space-y-4 p-4'>
        <div className='flex items-start justify-between gap-3'>
          <div className='min-w-0 space-y-1'>
            <div className='flex flex-wrap items-center gap-2'>
              <h3 className='truncate text-sm font-semibold'>
                {props.task.prompt || t('Video task')}
              </h3>
              <Badge variant={getStatusVariant(props.task.status)}>
                {t(props.task.status)}
              </Badge>
            </div>
            <p className='text-muted-foreground text-xs'>{modelSummary}</p>
          </div>
          <div className='flex shrink-0 items-center gap-1'>
            <Button
              aria-label={t('Copy task ID')}
              size='icon-sm'
              type='button'
              variant='ghost'
              onClick={() => props.onCopy(props.task.task_id)}
            >
              <ClipboardIcon className='size-4' />
            </Button>
            {canPlay ? (
              <>
                <Button
                  aria-label={t('View full screen')}
                  size='icon-sm'
                  type='button'
                  variant='ghost'
                  onClick={() => props.onPreview(props.task)}
                >
                  <Maximize2Icon className='size-4' />
                </Button>
                <Button
                  aria-label={t('Download video')}
                  size='icon-sm'
                  type='button'
                  variant='ghost'
                  onClick={() =>
                    downloadUrl(
                      getVideoTaskContentUrl(props.task.task_id),
                      `${props.task.task_id}.mp4`
                    )
                  }
                >
                  <DownloadIcon className='size-4' />
                </Button>
              </>
            ) : null}
            <Button
              aria-label={t('Delete task')}
              size='icon-sm'
              type='button'
              variant='ghost'
              onClick={() => props.onDelete(props.task.task_id)}
            >
              <Trash2Icon className='size-4' />
            </Button>
          </div>
        </div>

        <div className='space-y-2'>
          <div className='flex items-center justify-between text-xs'>
            <span className='text-muted-foreground'>{t('Progress')}</span>
            <span className='font-medium tabular-nums'>{progress}%</span>
          </div>
          <Progress value={progress} />
        </div>

        <code className='text-muted-foreground block text-xs break-all'>
          {props.task.task_id}
        </code>
        {props.task.error ? (
          <div className='text-destructive text-xs'>{props.task.error}</div>
        ) : null}
      </div>
    </article>
  )
}

export function PlaygroundVideo(props: PlaygroundVideoProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { copyToClipboard } = useCopyToClipboard()
  const [prompt, setPrompt] = useState('')
  const [aspectRatio, setAspectRatio] = useState<string>('16:9')
  const [duration, setDuration] = useState<number>(15)
  const [quality, setQuality] = useState<string>('standard')
  const [referenceImages, setReferenceImages] = useState<PlaygroundUpload[]>([])
  const [referenceVideos, setReferenceVideos] = useState<PlaygroundUpload[]>([])
  const [referenceAudios, setReferenceAudios] = useState<PlaygroundUpload[]>([])
  const [previewTask, setPreviewTask] = useState<VideoTask | null>(null)
  const [storedTasks, setStoredTasks] = useState<VideoTask[]>(loadVideoTasks)
  const [taskIds, setTaskIds] = useState<string[]>(() => {
    const storedTaskIds = loadVideoTasks().map((task) => task.task_id)
    return [...new Set([...getStoredTaskIds(), ...storedTaskIds])].slice(
      0,
      MAX_STORED_VIDEO_TASKS
    )
  })

  const updateStoredTasks = (updater: (tasks: VideoTask[]) => VideoTask[]) => {
    setStoredTasks((current) => {
      const next = updater(current).slice(0, MAX_STORED_VIDEO_TASKS)
      storeVideoTasks(next)
      return next
    })
  }

  const tasksQuery = useQuery({
    queryKey: ['playground-video-tasks', taskIds],
    queryFn: async () => {
      const results = await Promise.allSettled(taskIds.map(getVideoTask))
      return results.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value] : []
      )
    },
    enabled: taskIds.length > 0,
    refetchInterval: (query) => {
      if (hasActiveTask(query.state.data)) return 3000
      return false
    },
  })

  const createMutation = useMutation({
    mutationFn: createVideoTask,
    onError: (error) => {
      toast.error(t(getPlaygroundGenerationErrorMessage(error)))
    },
    onSuccess: async (task) => {
      toast.success(t('Video task submitted'))
      setPrompt('')
      const nextTaskIds = [task.task_id, ...taskIds]
      setTaskIds(nextTaskIds)
      storeTaskIds(nextTaskIds)
      updateStoredTasks((current) => mergeVideoTasks(current, [task]))
      await queryClient.invalidateQueries({
        queryKey: ['playground-video-tasks'],
      })
    },
  })
  useEffect(() => {
    if (!tasksQuery.data || tasksQuery.data.length === 0) return
    updateStoredTasks((current) => mergeVideoTasks(current, tasksQuery.data))
  }, [tasksQuery.data])

  const sortedTasks = useMemo(() => {
    return mergeVideoTasks(storedTasks, tasksQuery.data ?? [])
  }, [storedTasks, tasksQuery.data])

  const canSubmit =
    prompt.trim().length > 0 && props.modelValue && !createMutation.isPending
  let taskListContent = (
    <div className='text-muted-foreground flex h-40 items-center justify-center rounded-xl border text-sm'>
      {t('No video tasks yet')}
    </div>
  )

  if (tasksQuery.isLoading) {
    taskListContent = (
      <div className='text-muted-foreground flex h-40 items-center justify-center gap-2 rounded-xl border text-sm'>
        <LoaderCircleIcon className='size-4 animate-spin' />
        {t('Loading video tasks')}
      </div>
    )
  } else if (sortedTasks.length > 0) {
    taskListContent = (
      <div className='grid gap-4 lg:grid-cols-2'>
        {sortedTasks.map((task) => (
          <VideoTaskCard
            key={task.task_id}
            task={task}
            onCopy={copyToClipboard}
            onDelete={(taskId) => {
              const nextTaskIds = taskIds.filter((item) => item !== taskId)
              setTaskIds(nextTaskIds)
              storeTaskIds(nextTaskIds)
              updateStoredTasks((current) =>
                current.filter((task) => task.task_id !== taskId)
              )
              queryClient.removeQueries({
                queryKey: ['playground-video-tasks', taskIds],
              })
              toast.success(t('Video task removed'))
            }}
            onPreview={setPreviewTask}
          />
        ))}
      </div>
    )
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSubmit) return

    createMutation.mutate(
      buildVideoPayload(
        props.modelValue,
        props.groupValue,
        prompt.trim(),
        aspectRatio,
        duration,
        quality,
        referenceImages,
        referenceVideos,
        referenceAudios
      )
    )
  }

  return (
    <div className='min-h-0 flex-1 overflow-y-auto px-4 py-6 md:px-6'>
      <div className='mx-auto flex w-full max-w-6xl flex-col items-center gap-6'>
        <div className='flex flex-col items-center gap-3 text-center'>
          <div className='border-primary/20 bg-primary/10 text-primary flex size-14 items-center justify-center rounded-2xl border shadow-sm'>
            <VideoIcon className='size-7' />
          </div>
          <div>
            <h2 className='text-2xl font-semibold tracking-normal md:text-4xl'>
              {t('Video Studio')}
            </h2>
            <p className='text-muted-foreground mt-2 text-sm'>
              {t('Create and track video tasks')}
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
                <FilmIcon className='size-5' />
              </div>
              <Textarea
                className='min-h-28 resize-none border-0 bg-transparent px-0 text-base shadow-none focus-visible:ring-0 md:text-lg'
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                placeholder={t('Describe the video you want to generate')}
              />
            </div>

            <div className='grid gap-2 md:grid-cols-3'>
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
              <PlaygroundMediaUpload
                description={t('MP4 or MOV, up to {{count}} MB', {
                  count: 200,
                })}
                kind='video'
                label={t('Reference videos')}
                maxFiles={MAX_REFERENCE_VIDEOS}
                maxSizeMB={200}
                uploads={referenceVideos}
                onChange={setReferenceVideos}
              />
              <PlaygroundMediaUpload
                description={t('MP3, WAV or AAC, up to {{count}} MB', {
                  count: 50,
                })}
                kind='audio'
                label={t('Reference audio')}
                maxFiles={1}
                maxSizeMB={50}
                uploads={referenceAudios}
                onChange={setReferenceAudios}
              />
            </div>

            <div className='border-border/60 flex flex-col gap-3 border-t pt-4 xl:flex-row xl:items-center xl:justify-between'>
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
                <Select value={aspectRatio} onValueChange={setAspectRatio}>
                  <SelectTrigger className='h-10 w-[96px] rounded-xl'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {ASPECT_RATIO_OPTIONS.map((option) => (
                        <SelectItem key={option} value={option}>
                          {option}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <Select
                  value={String(duration)}
                  onValueChange={(value) => setDuration(Number(value))}
                >
                  <SelectTrigger className='h-10 w-[96px] rounded-xl'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {DURATION_OPTIONS.map((option) => (
                        <SelectItem key={option} value={String(option)}>
                          {t('{{count}} seconds', { count: option })}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <Select value={quality} onValueChange={setQuality}>
                  <SelectTrigger className='h-10 w-[108px] rounded-xl'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {QUALITY_OPTIONS.map((option) => (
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
                    ? t('Submitting...')
                    : t('Generate video')}
                </Button>
              </div>
            </div>
          </div>
        </form>

        <section className='w-full space-y-4'>
          <div className='flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between'>
            <div>
              <h2 className='text-base font-semibold'>
                {t('Recent video tasks')}
              </h2>
              <p className='text-muted-foreground text-xs'>
                {t('Submitted tasks poll automatically until they finish')}
              </p>
            </div>
            <Button
              disabled={tasksQuery.isFetching}
              type='button'
              variant='outline'
              onClick={() => tasksQuery.refetch()}
            >
              <RefreshCwIcon
                className={
                  tasksQuery.isFetching ? 'size-4 animate-spin' : 'size-4'
                }
              />
              {tasksQuery.isFetching ? t('Refreshing...') : t('Refresh')}
            </Button>
          </div>

          {taskListContent}
        </section>
      </div>
      <Dialog
        open={previewTask !== null}
        onOpenChange={(open) => {
          if (!open) setPreviewTask(null)
        }}
      >
        <DialogContent className='h-[92vh] max-w-[96vw] bg-black p-2 text-white sm:max-w-[96vw]'>
          <DialogTitle className='sr-only'>{t('Video preview')}</DialogTitle>
          {previewTask ? (
            <video
              className='size-full object-contain'
              controls
              autoPlay
              src={getVideoTaskContentUrl(previewTask.task_id)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  )
}
