/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). New file — do not upstream. */

import { useChat as useChat_default } from '@ai-sdk/react'
import { type PropsWithChildren, useEffect, useRef } from 'react'

import { messageBookkeepingThrottleMs } from '@/chats/chat-throttle'
import { useCurrentChatSession } from '@/chats/chat-store'
import type { SaveStreamingMessageFunction, ThunderboltUIMessage } from '@/types'

type StreamingSaveBoundaryProps = PropsWithChildren<{
  saveStreamingMessage: SaveStreamingMessageFunction
  useChat?: typeof useChat_default
}>

/**
 * Persist an in-flight assistant message ONCE, when it first produces content —
 * where upstream persists it every 500 ms for the whole stream.
 *
 * ⚠⚠ Why, measured on a customer machine. Those saves exist only for crash
 * recovery; the authoritative save runs in the chat instance's `onFinish`
 * regardless. But each one writes the message IN FULL, and PowerSync records every
 * write as a complete copy of the row in its upload queue. The message grows, so
 * each copy is larger than the last, and the queue cost of one message goes as the
 * SQUARE of how long it streams. That came to 35 442 queue rows for 1038 messages
 * — 34 apiece — 1.28 GB in five days, 101 MB for one ten-minute answer, a database
 * of 1.5 GB, and an application that hung opening it. None of it could ever leave
 * the device: the queue drains only while sync is connected, and this deployment
 * runs signed in with sync off, which is why upstream never sees this.
 *
 * ⚠⚠ Why ONCE rather than not at all. Saving nothing was the first cut, and it
 * broke something the partial saves were quietly holding up: with no assistant row
 * at all, a crashed thread ends with a USER message, and `useChatAutomation`
 * auto-runs a thread in exactly that shape (`use-chat-automation.tsx:28-36`). The
 * turn would be REPLAYED on reopening — tool calls, deliveries and all. Their own
 * guards against that are saved markers (`stoppedByUser`), and a crash sets none.
 * Losing a turn was the trade that was agreed; performing it twice was not.
 *
 * One save per message costs one queue row per turn instead of thirty-four, keeps
 * the thread from ever ending on a bare prompt, and leaves the crash survivor the
 * opening of the answer rather than nothing.
 */
export const StreamingSaveBoundary = ({
  children,
  saveStreamingMessage,
  useChat = useChat_default,
}: StreamingSaveBoundaryProps) => {
  const { chatInstance, id: chatThreadId } = useCurrentChatSession()
  const { status, messages } = useChat({ chat: chatInstance, experimental_throttle: messageBookkeepingThrottleMs })
  /** Message ids already written. Survives re-renders; one entry per streamed turn. */
  const saved = useRef(new Set<string>())

  useEffect(() => {
    if (status !== 'streaming') {
      return
    }
    const latest: ThunderboltUIMessage | undefined = messages[messages.length - 1]
    if (latest?.role !== 'assistant' || saved.current.has(latest.id)) {
      return
    }
    // `step-start` alone is not content: a row holding only that is the empty
    // assistant message other code treats as nothing having happened.
    if (!latest.parts.some((part) => part.type !== 'step-start')) {
      return
    }
    saved.current.add(latest.id)
    saveStreamingMessage({
      threadId: chatThreadId,
      message: latest,
      parentId: messages[messages.length - 2]?.id ?? null,
    })
  }, [messages, status, chatThreadId, saveStreamingMessage])

  return children
}
