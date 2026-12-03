/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'bun:test'
import type { ModelMessage } from 'ai'
import type { StoredFile } from '@/lib/file-blob-storage'
import { withImageFollowUp } from './image-follow-up'
import { createPageChannel, type TakenPage } from './page-channel'
import { takeInMcpResult } from './resource-intake'
import { announceStoredPages, pageMediaParts } from './wrap-mcp-tools'

const messages: ModelMessage[] = [{ role: 'user', content: 'посмотри страницу' }]

const page = (over: Partial<TakenPage> = {}): TakenPage => ({
  localFileId: 'f1',
  filename: 'page-1.png',
  mimeType: 'image/png',
  toolName: 'app_inspect',
  data: 'AAA',
  ...over,
})

describe('withImageFollowUp', () => {
  it('leaves the turn alone when nothing was taken', async () => {
    expect(await withImageFollowUp(messages, [], 'supported')).toBe(messages)
  })

  it.each([['unsupported' as const], [undefined]])(
    'leaves the turn alone when image support is %s',
    async (support) => {
      expect(await withImageFollowUp(messages, [page()], support)).toBe(messages)
    },
  )

  /*
   * ⚠ The delivery itself is `hydrateAttachmentsAsFileParts` — the path a user's
   * attachment takes, measured working on the perimeter's own wire while a hand-built
   * `user` turn was not. This asserts the page reaches the model THROUGH it: the file
   * part the provider turns into `image_url`, with the bytes read from the store.
   */
  it('carries a stored page as the file part the attachment path produces', async () => {
    const stored = {
      id: 'zc-page-1',
      filename: 'page-1.png',
      mimeType: 'image/png',
      size: 4,
      blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' }),
      createdAt: Date.now(),
    } satisfies StoredFile

    const sent = await withImageFollowUp(messages, [page({ localFileId: stored.id })], 'supported', {
      getAttachment: async (id: string) => (id === stored.id ? stored : null),
      getTransformer: async () => null,
    })

    expect(sent).toHaveLength(messages.length + 1)
    const carried = sent.at(-1)
    expect(carried?.role).toBe('user')
    const parts = carried?.content as Array<{ type: string; mediaType?: string }>
    expect(parts.some((part) => part.type === 'file' && part.mediaType === 'image/png')).toBe(true)
    // The provenance line, so the model does not read the page as a request from the user.
    expect(JSON.stringify(parts)).toContain('app_inspect')
  })
})

describe('announceStoredPages', () => {
  it('announces the images a result stored, and nothing else', async () => {
    const channel = createPageChannel()
    const kept: StoredFile[] = []
    const taken = takeInMcpResult(
      {
        content: [
          { type: 'text', text: 'Page 1 of 6' },
          { type: 'image', data: Buffer.from('png-bytes').toString('base64'), mimeType: 'image/png' },
          {
            type: 'resource',
            resource: {
              uri: 'file:///notes.pdf',
              mimeType: 'application/pdf',
              blob: Buffer.from('pdf').toString('base64'),
            },
          },
        ],
      },
      'app_inspect',
      'call-1',
      { putAttachment: async (file: StoredFile) => void kept.push(file), now: () => 1 },
    )
    await taken.written

    announceStoredPages(channel, taken.images, 'app_inspect', 'call-1')

    expect(channel.drain()).toEqual([
      {
        localFileId: kept[0]!.id,
        filename: 'page-1.png',
        mimeType: 'image/png',
        toolName: 'app_inspect',
        data: Buffer.from('png-bytes').toString('base64'),
      },
    ])
  })

  it('drains once: a page handed over is not handed over again', () => {
    const channel = createPageChannel()
    channel.take('call-1', [page()])

    expect(channel.drain()).toHaveLength(1)
    expect(channel.drain()).toEqual([])
  })
})

describe('pageMediaParts', () => {
  /*
   * The hand-over on the path that runs the built-in agent: Pi reads a `media` part out
   * of the projection and hoists it onto the wire itself. These pin the two gates — the
   * declared verdict, and the bytes being THIS request's.
   */
  it('speaks the page as a media part when the model is declared to see images', () => {
    const channel = createPageChannel()
    channel.take('call-1', [page({ data: 'QUFB' })])

    expect(pageMediaParts(channel, 'call-1', 'supported')).toEqual([
      { type: 'media', data: 'QUFB', mediaType: 'image/png' },
    ])
  })

  it.each([['unsupported' as const], [undefined]])('says nothing when image support is %s', (support) => {
    const channel = createPageChannel()
    channel.take('call-1', [page()])

    expect(pageMediaParts(channel, 'call-1', support)).toEqual([])
  })

  it('says nothing for another call, and nothing without a channel', () => {
    const channel = createPageChannel()
    channel.take('call-1', [page()])

    expect(pageMediaParts(channel, 'call-2', 'supported')).toEqual([])
    expect(pageMediaParts(undefined, 'call-1', 'supported')).toEqual([])
  })
})
