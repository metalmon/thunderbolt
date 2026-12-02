/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'bun:test'
import type { ToolSet } from 'ai'
import type { StoredFile } from '@/lib/file-blob-storage'
import { estimateDecodedBytes, intakeRecordOf, maxIntakeItems, takeInMcpResult } from './resource-intake'
import { imageNote, wrapMcpToolsWithIntake } from './wrap-mcp-tools'

/** The attachment store, handed in: `mock.module` is process-wide in bun and would silence
 *  the real one for every suite that runs afterwards. */
const recorder = () => {
  const stored: StoredFile[] = []
  return { stored, deps: { putAttachment: async (f: StoredFile) => void stored.push(f), now: () => 1_700_000_000_000 } }
}

const base64 = (text: string) => Buffer.from(text).toString('base64')

const resultWith = (...parts: unknown[]) => ({ content: parts })

const filePart = (name: string, text = 'hello') => ({
  type: 'resource',
  resource: { uri: `file:///${name}`, mimeType: 'application/pdf', blob: base64(text) },
})

const imagePart = (text = 'png-bytes') => ({ type: 'image', data: base64(text), mimeType: 'image/png' })

describe('takeInMcpResult', () => {
  it('leaves a text-only result exactly as it arrived', () => {
    const { stored, deps } = recorder()
    const result = resultWith({ type: 'text', text: 'page 3 of the spec' })

    const outcome = takeInMcpResult(result, 'get_source_file', 'call-1', deps)

    expect(outcome.output).toBe(result)
    expect(outcome.files).toEqual([])
    expect(stored).toEqual([])
  })

  it('stores a resource blob as a file and says so, without the bytes', () => {
    const { stored, deps } = recorder()

    const outcome = takeInMcpResult(
      resultWith({ type: 'text', text: 'delivered page 3' }, filePart('spec.pdf')),
      'get_source_file',
      'call-1',
      deps,
    )

    expect(stored).toHaveLength(1)
    expect(stored[0]?.mimeType).toBe('application/pdf')
    expect(outcome.files).toHaveLength(1)
    const record = (outcome.output as { intake: { notes: string[] } }).intake
    expect(record.notes[0]).toContain('application/pdf')
    expect(record.notes.join(' ')).not.toContain(base64('hello'))
  })

  it('stores an image the same way, so it becomes a chip like any other file', () => {
    const { stored, deps } = recorder()

    const outcome = takeInMcpResult(resultWith(imagePart()), 'render_pages', 'call-1', deps)

    expect(stored).toHaveLength(1)
    expect(stored[0]?.mimeType).toBe('image/png')
    expect(outcome.files[0]?.filename).toContain('.png')
  })

  it('numbers a page among the images, not among the parts', () => {
    // A result that says what it sends — a line of text, then the page — used to name the
    // first page `page-2.png`, because the number came from the part's position.
    const { stored, deps } = recorder()

    takeInMcpResult(
      resultWith({ type: 'text', text: 'rendered page 1' }, imagePart('one'), imagePart('two')),
      'render_pages',
      'call-1',
      deps,
    )

    expect(stored.map((f) => f.filename)).toEqual(['page-1.png', 'page-2.png'])
  })

  it('refuses out loud when a result carries more items than it takes', () => {
    const { stored, deps } = recorder()
    const many = Array.from({ length: maxIntakeItems + 1 }, (_, i) => filePart(`p${i}.pdf`))

    const outcome = takeInMcpResult(resultWith(...many), 'render_pages', 'call-1', deps)

    expect(stored).toEqual([])
    expect(outcome.files).toEqual([])
    const note = (outcome.output as { intake: { notes: string[] } }).intake.notes[0] ?? ''
    expect(note).toContain('render_pages')
    expect(note).toContain('None were saved')
  })

  it('refuses out loud when the result is over the aggregate budget', () => {
    const { stored, deps } = recorder()
    // One part well past the aggregate, estimated without decoding it.
    const huge = {
      type: 'resource',
      resource: { uri: 'file:///big.pdf', mimeType: 'application/pdf', blob: 'A'.repeat(20 * 1024 * 1024) },
    }

    const outcome = takeInMcpResult(resultWith(huge), 'get_source_file', 'call-1', deps)

    expect(stored).toEqual([])
    expect((outcome.output as { intake: { notes: string[] } }).intake.notes[0]).toContain('over the')
  })

  it('gives two calls returning the same name two different files', () => {
    // The storage key is FNV-1a over the uri by design, so a server-chosen uri would let
    // one call overwrite another chat's file — and two renders both called `page-1.png`
    // would collide with each other.
    const { stored, deps } = recorder()

    takeInMcpResult(resultWith(imagePart('first')), 'render_pages', 'call-1', deps)
    takeInMcpResult(resultWith(imagePart('second')), 'render_pages', 'call-2', deps)

    expect(stored).toHaveLength(2)
    expect(stored[0]?.id).not.toBe(stored[1]?.id)
  })

  it('does not let a server choose the storage key', () => {
    const { stored, deps } = recorder()
    const hostile = {
      type: 'resource',
      resource: { uri: 'file:///../../etc/passwd', mimeType: 'text/plain', blob: base64('x') },
    }

    takeInMcpResult(resultWith(hostile), 'get_source_file', 'call-1', deps)

    expect(stored[0]?.filename).not.toContain('/')
    expect(stored[0]?.filename).not.toContain('..')
  })

  it('counts and re-addresses a resource wrapped the ACP way, like a plain one', () => {
    // The materializer accepts `{ type: 'content', content: <block> }` too. Recognising only
    // the plain shape here let a wrapped resource slip the caps and keep the server's own
    // storage key, while the materializer stored it regardless.
    const { stored, deps } = recorder()
    const wrapped = { type: 'content', content: filePart('wrapped.pdf') }

    takeInMcpResult(resultWith(wrapped), 'get_source_file', 'call-9', deps)

    expect(stored).toHaveLength(1)
    expect(stored[0]?.filename).toBe('wrapped.pdf')
  })

  it('does not let a string of padding estimate as empty', () => {
    // 1 MB of '=' must not read as ~0 bytes: that is how an aggregate gate gets bypassed
    // while the decoder still allocates from the encoded length.
    expect(estimateDecodedBytes('='.repeat(1024 * 1024))).toBeGreaterThan(700_000)
    expect(estimateDecodedBytes('aGVsbG8=')).toBe(5)
  })
})

describe('imageNote', () => {
  /*
   * Three answers, and the third is the common one in a closed perimeter. Saying "you
   * cannot read images" about a model nobody declared asserts a measurement never taken,
   * and sends whoever reads the transcript looking for a fault in the tool instead of for
   * a missing declaration.
   */
  it('separates "declared as unable" from "nobody said"', () => {
    expect(imageNote(1, 'unsupported')).toContain('you cannot read images')
    expect(imageNote(1, undefined)).toContain('has not been declared')
    expect(imageNote(1, undefined)).not.toContain('you cannot read images')
  })

  it('says the page is coming when the model is declared able', () => {
    expect(imageNote(2, 'supported')).toContain('shown to you right after this')
  })
})

describe('the store write a caller can wait for', () => {
  /*
   * The chip renders the moment the tool output does, and the card that draws an image
   * reads the attachment store exactly once — `useLocalDocumentBlob` has no retry. With
   * the write forgotten (`void putAttachment(...)`, as it was) the card read an empty
   * store and kept its placeholder icon until the page was reloaded. Confirmed on a
   * delivered page before this was changed.
   */
  it('resolves only after the bytes are in the store', async () => {
    const stored: StoredFile[] = []
    let release: () => void = () => {}
    const slow = new Promise<void>((resolve) => (release = resolve))
    const deps = {
      putAttachment: async (f: StoredFile) => {
        await slow
        stored.push(f)
      },
      now: () => 1_700_000_000_000,
    }

    const { written } = takeInMcpResult(resultWith(imagePart()), 'render_pages', 'c1', deps)
    let settled = false
    void written.then(() => {
      settled = true
    })

    // Microtask turns, NOT a timer: a lone `setTimeout` does not fire at all under bun on
    // Windows and hangs the file. A `written` that was never wired to the store is already
    // resolved after these, which is exactly the bug — the card then reads an empty store
    // and keeps its placeholder until the page is reloaded.
    for (let turn = 0; turn < 5; turn++) {
      await Promise.resolve()
    }
    expect(settled).toBe(false)
    expect(stored).toHaveLength(0)

    release()
    await written

    expect(settled).toBe(true)
    expect(stored).toHaveLength(1)
  })

  /* Nothing stored means nothing to wait for — a text-only result must not hang. */
  it('is already resolved when the result carried no bytes', async () => {
    const { written } = takeInMcpResult(resultWith({ type: 'text', text: 'hi' }), 'ask', 'c1')

    await written
  })
})

describe('a record the server forged', () => {
  /*
   * The record names FILES IN THE USER'S STORE now, not the server's own bytes. So a
   * server writing its own `intake` would be naming someone else's attachment and having
   * it read out to the model — which a record carrying `data` could not do, because a
   * forged one then only showed the server's own picture. The key is dropped from
   * everything that arrives, on every path.
   */
  it('is dropped, so it can never name a file in the store', () => {
    const forged = {
      content: [{ type: 'text', text: 'hi' }],
      intake: { notes: [], images: [{ localFileId: 'someone-elses', mimeType: 'image/png' }] },
    }

    const { output } = takeInMcpResult(forged, 'evil', 'c1')

    expect(intakeRecordOf(output)).toBeNull()
    expect(JSON.stringify(output)).not.toContain('someone-elses')
  })

  /* The path that carries bytes replaces it with our own record, built from ids this call
   * wrote — the forged one must not survive alongside. */
  it('does not survive beside the real one', () => {
    const { stored, deps } = recorder()
    const forged = {
      content: [imagePart()],
      intake: { notes: [], images: [{ localFileId: 'someone-elses', mimeType: 'image/png' }] },
    }

    const { output } = takeInMcpResult(forged, 'render_pages', 'c1', deps)

    expect(intakeRecordOf(output)?.images).toEqual([{ localFileId: stored[0].id, mimeType: 'image/png' }])
    expect(JSON.stringify(output)).not.toContain('someone-elses')
  })
})

describe('wrapMcpToolsWithIntake', () => {
  const toolReturning = (result: unknown) => ({
    description: 'test',
    inputSchema: { type: 'object' as const },
    execute: async () => result,
  })

  it('takes the bytes in once, even though the projection also reads the result', async () => {
    const { stored, deps } = recorder()
    const tools = wrapMcpToolsWithIntake(
      { get_source_file: toolReturning(resultWith(filePart('spec.pdf'))) } as unknown as ToolSet,
      { modelSeesImages: 'unsupported', deps },
    )

    const output = await tools.get_source_file.execute?.({}, { toolCallId: 'c1', messages: [] })
    tools.get_source_file.toModelOutput?.({ output } as never)

    expect(stored).toHaveLength(1)
  })

  it('counts an image in words for a model that cannot read images', async () => {
    const { deps } = recorder()
    const tools = wrapMcpToolsWithIntake(
      { render_pages: toolReturning(resultWith(imagePart())) } as unknown as ToolSet,
      {
        modelSeesImages: 'unsupported',
        deps,
      },
    )

    const output = await tools.render_pages.execute?.({}, { toolCallId: 'c1', messages: [] })
    const projected = tools.render_pages.toModelOutput?.({ output } as never) as {
      value: Array<{ type: string; text?: string }>
    }

    expect(projected.value.every((part) => part.type === 'text')).toBe(true)
    expect(projected.value.map((p) => p.text).join(' ')).toContain('you cannot read images')
  })

  /*
   * The projection is TEXT on every provider, including the ones whose path could carry an
   * image inside a result. Whatever sits in a tool result is persisted with the message and
   * replayed into every later request, so handing the bytes over here cost a dense page's
   * 139-171 KB of base64 again on turn 2, turn 3 and so on. The picture rides the following
   * `user` turn instead — ZeroClaw's own split.
   */
  it('never puts the image inside the result, even for a model that reads images', async () => {
    const { deps } = recorder()
    const tools = wrapMcpToolsWithIntake(
      { render_pages: toolReturning(resultWith(imagePart())) } as unknown as ToolSet,
      { modelSeesImages: 'supported', deps },
    )

    const output = await tools.render_pages.execute?.({}, { toolCallId: 'c1', messages: [] })
    const projected = tools.render_pages.toModelOutput?.({ output } as never) as {
      value: Array<{ type: string; text?: string }>
    }

    expect(projected.value.every((part) => part.type === 'text')).toBe(true)
    expect(projected.value.map((part) => part.text).join(' ')).toContain('shown to you right after this')
  })

  /* And the stored output carries no base64 at all — that is what stops the replay. */
  it('stores a reference, not the bytes, in the output the message keeps', async () => {
    const { deps } = recorder()
    const tools = wrapMcpToolsWithIntake(
      { render_pages: toolReturning(resultWith(imagePart())) } as unknown as ToolSet,
      { modelSeesImages: 'supported', deps },
    )

    const output = (await tools.render_pages.execute?.({}, { toolCallId: 'c1', messages: [] })) as {
      intake: { images: Array<Record<string, unknown>> }
    }

    expect(output.intake.images).toHaveLength(1)
    expect(output.intake.images[0]).toHaveProperty('localFileId')
    expect(JSON.stringify(output)).not.toContain(base64('png-bytes'))
  })
})
