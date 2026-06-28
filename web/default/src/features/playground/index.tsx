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
import { ImageIcon, MessageSquareIcon, VideoIcon } from 'lucide-react'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

import { PlaygroundChat } from './components/chat/playground-chat'
import { PlaygroundImage } from './components/image/playground-image'
import { PlaygroundInput } from './components/input/playground-input'
import { PlaygroundVideo } from './components/video/playground-video'
import { DEFAULT_CONFIG, STORAGE_KEYS } from './constants'
import {
  useChatHandler,
  usePlaygroundConversation,
  usePlaygroundOptions,
  usePlaygroundState,
} from './hooks'
import type { ModelOption, PlaygroundConfig } from './types'

type PlaygroundTab = 'chat' | 'image' | 'video'
type PlaygroundModelSelection = Pick<PlaygroundConfig, 'model' | 'group'>

function getDefaultSelection(): PlaygroundModelSelection {
  return {
    model: DEFAULT_CONFIG.model,
    group: DEFAULT_CONFIG.group,
  }
}

function loadModelSelection(storageKey: string): PlaygroundModelSelection {
  if (typeof window === 'undefined') {
    return getDefaultSelection()
  }

  try {
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) {
      return getDefaultSelection()
    }

    const parsed = JSON.parse(raw) as Partial<PlaygroundModelSelection>
    return {
      model:
        typeof parsed.model === 'string' ? parsed.model : DEFAULT_CONFIG.model,
      group:
        typeof parsed.group === 'string' ? parsed.group : DEFAULT_CONFIG.group,
    }
  } catch {
    return getDefaultSelection()
  }
}

function saveModelSelection(
  storageKey: string,
  selection: PlaygroundModelSelection
) {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(storageKey, JSON.stringify(selection))
}

export function Playground() {
  const { t } = useTranslation()
  const [activeTab, setActiveTab] = useState<PlaygroundTab>('chat')
  const [imageModels, setImageModels] = useState<ModelOption[]>([])
  const [videoModels, setVideoModels] = useState<ModelOption[]>([])
  const [imageSelection, setImageSelection] = useState<PlaygroundModelSelection>(
    () => loadModelSelection(STORAGE_KEYS.IMAGE_CONFIG)
  )
  const [videoSelection, setVideoSelection] = useState<PlaygroundModelSelection>(
    () => loadModelSelection(STORAGE_KEYS.VIDEO_CONFIG)
  )
  const {
    config,
    parameterEnabled,
    messages,
    isLoadingMessages,
    models,
    groups,
    updateMessages,
    setModels,
    setGroups,
    updateConfig,
    clearMessages,
  } = usePlaygroundState()

  const updateImageSelection = useCallback(
    <K extends keyof PlaygroundModelSelection>(
      key: K,
      value: PlaygroundModelSelection[K]
    ) => {
      setImageSelection((prev) => {
        const updated = { ...prev, [key]: value }
        saveModelSelection(STORAGE_KEYS.IMAGE_CONFIG, updated)
        return updated
      })
    },
    []
  )

  const updateVideoSelection = useCallback(
    <K extends keyof PlaygroundModelSelection>(
      key: K,
      value: PlaygroundModelSelection[K]
    ) => {
      setVideoSelection((prev) => {
        const updated = { ...prev, [key]: value }
        saveModelSelection(STORAGE_KEYS.VIDEO_CONFIG, updated)
        return updated
      })
    },
    []
  )

  const { sendChat, stopGeneration, isGenerating } = useChatHandler({
    config,
    parameterEnabled,
    onMessageUpdate: updateMessages,
  })

  const {
    editingMessageKey,
    handleSendMessage,
    handleRegenerateMessage,
    handleEditMessage,
    handleEditOpenChange,
    applyEdit,
    handleDeleteMessage,
  } = usePlaygroundConversation({
    messages,
    updateMessages,
    sendChat,
  })

  const handleClearMessages = () => {
    handleEditOpenChange(false)
    clearMessages()
  }

  const { isLoadingModels } = usePlaygroundOptions({
    currentGroup: config.group,
    currentModel: config.model,
    setGroups,
    setModels,
    updateConfig,
  })
  const { isLoadingModels: isLoadingImageModels } = usePlaygroundOptions({
    currentGroup: imageSelection.group,
    currentModel: imageSelection.model,
    setGroups,
    setModels: setImageModels,
    updateConfig: updateImageSelection,
  })
  const { isLoadingModels: isLoadingVideoModels } = usePlaygroundOptions({
    currentGroup: videoSelection.group,
    currentModel: videoSelection.model,
    setGroups,
    setModels: setVideoModels,
    updateConfig: updateVideoSelection,
  })

  return (
    <div className='relative flex size-full min-h-0 flex-col overflow-hidden'>
      <Tabs
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as PlaygroundTab)}
        className='min-h-0 flex-1 gap-0'
      >
        <div className='border-border/70 bg-background/95 flex shrink-0 justify-center border-b px-4 py-2 backdrop-blur'>
          <TabsList className='grid w-full max-w-sm grid-cols-3'>
            <TabsTrigger value='chat'>
              <MessageSquareIcon className='size-4' />
              {t('Chat')}
            </TabsTrigger>
            <TabsTrigger value='image'>
              <ImageIcon className='size-4' />
              {t('Image')}
            </TabsTrigger>
            <TabsTrigger value='video'>
              <VideoIcon className='size-4' />
              {t('Video')}
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value='chat' className='min-h-0 overflow-hidden'>
          <PlaygroundChat
            messages={messages}
            isLoadingMessages={isLoadingMessages}
            onRegenerateMessage={handleRegenerateMessage}
            onEditMessage={handleEditMessage}
            onDeleteMessage={handleDeleteMessage}
            onSelectPrompt={handleSendMessage}
            isGenerating={isGenerating}
            editingKey={editingMessageKey}
            onCancelEdit={handleEditOpenChange}
            onSaveEdit={(newContent) => applyEdit(newContent, false)}
            onSaveEditAndSubmit={(newContent) => applyEdit(newContent, true)}
          />
        </TabsContent>

        <TabsContent
          value='image'
          className='flex min-h-0 flex-col overflow-hidden'
        >
          <PlaygroundImage
            groups={groups}
            groupValue={imageSelection.group}
            isModelLoading={isLoadingImageModels}
            models={imageModels}
            modelValue={imageSelection.model}
            onGroupChange={(value) => updateImageSelection('group', value)}
            onModelChange={(value) => updateImageSelection('model', value)}
          />
        </TabsContent>

        <TabsContent
          value='video'
          className='flex min-h-0 flex-col overflow-hidden'
        >
          <PlaygroundVideo
            groups={groups}
            groupValue={videoSelection.group}
            isModelLoading={isLoadingVideoModels}
            models={videoModels}
            modelValue={videoSelection.model}
            onGroupChange={(value) => updateVideoSelection('group', value)}
            onModelChange={(value) => updateVideoSelection('model', value)}
          />
        </TabsContent>
      </Tabs>

      {activeTab === 'chat' ? (
        <div className='mx-auto w-full max-w-4xl'>
          <PlaygroundInput
            disabled={isGenerating}
            groups={groups}
            groupValue={config.group}
            isGenerating={isGenerating}
            isModelLoading={isLoadingModels}
            modelValue={config.model}
            models={models}
            onGroupChange={(value) => updateConfig('group', value)}
            onClearMessages={handleClearMessages}
            onModelChange={(value) => updateConfig('model', value)}
            onStop={stopGeneration}
            onSubmit={handleSendMessage}
            hasMessages={messages.length > 0}
          />
        </div>
      ) : null}
    </div>
  )
}
