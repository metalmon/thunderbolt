/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { GroupedUIPart, ReasoningGroupUIPart } from '@/lib/assistant-message'
import type { ThunderboltUIMessage } from '@/types'
import type { ReasoningUIPart, TextUIPart, ToolUIPart } from 'ai'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { getClock } from '@/testing-library'
import { ContentViewProvider } from '@/content-view/context'
import { setupTestDatabase, teardownTestDatabase } from '@/dal/test-utils'
import { CanvasRegistryProvider } from '@/fork/zeroclaw/canvas-registry'
import { createTestProvider } from '@/test-utils/test-provider'
import { AssistantMessage, mountMessageParts } from './assistant-message'

const createReasoningPart = (text: string): ReasoningUIPart =>
  ({
    type: 'reasoning',
    text,
  }) as ReasoningUIPart

const createTextPart = (text: string): TextUIPart =>
  ({
    type: 'text',
    text,
  }) as TextUIPart

const createToolPart = (state: ToolUIPart['state'], toolName = 'search'): ToolUIPart =>
  ({
    type: `tool:${toolName}`,
    toolCallId: `call-${Math.random()}`,
    state,
    input: {},
    output: state === 'output-available' ? { result: 'data' } : undefined,
  }) as unknown as ToolUIPart

const createReasoningGroupPart = (
  items: Array<{ type: 'reasoning' | 'tool'; content: ReasoningUIPart | ToolUIPart; id: string }>,
): ReasoningGroupUIPart =>
  ({
    type: 'reasoning_group',
    items,
  }) as ReasoningGroupUIPart

const createdReport = (id: string) => ({
  id,
  filename: 'report.docx',
  mimeType: 'application/docx',
  size: 4,
  edited: false,
  savedAs: 'report.docx',
})

const createToolGroupPart = (tools: ToolUIPart[]): ReasoningGroupUIPart =>
  createReasoningGroupPart(tools.map((tool) => ({ type: 'tool' as const, content: tool, id: tool.toolCallId })))

/** A standalone ACP deliver_file tool part (as groupMessageParts lifts it out). */
const createDeliveredFilePart = (name: string, type = 'tool-deliver_file'): ToolUIPart =>
  ({
    type,
    toolCallId: `call-${name}`,
    state: 'output-available',
    input: {},
    output: {
      text: `Delivered ${name}`,
      deliveredFiles: [
        {
          localFileId: `zc-${name}`,
          filename: `${name}.pdf`,
          mimeType: 'application/pdf',
          size: 1,
          uri: `attachment://deliver/${name}.pdf`,
          title: `${name}.pdf`,
        },
      ],
    },
  }) as unknown as ToolUIPart

describe('mountMessageParts', () => {
  const testMessageId = 'test-message-id'
  const testReasoningTime: Record<string, number> = {}

  describe('empty parts', () => {
    it('renders synthetic loading part when no parts exist', () => {
      const result = mountMessageParts([], true, testMessageId, testReasoningTime)

      expect(result).toHaveLength(1)
      // Check that it's the synthetic loading component by checking the result structure
      expect(result[0]).toBeDefined()
    })
  })

  describe('reasoning parts', () => {
    it('renders reasoning part', () => {
      const reasoningPart = createReasoningPart('Let me think about this...')
      const parts: GroupedUIPart[] = [
        createReasoningGroupPart([{ type: 'reasoning', content: reasoningPart, id: 'reasoning-0' }]),
      ]
      const result = mountMessageParts(parts, false, testMessageId, testReasoningTime)

      expect(result).toHaveLength(1)
      expect(result[0]).toBeDefined()
    })
  })

  describe('text parts', () => {
    it('gives every text part the message-wide asks and its own offset once streaming ends', () => {
      const ask = (prompt: string) =>
        `<widget:ask mode="single" prompt="${prompt}" options='[{"id":"a","text":"A","isCorrect":true},{"id":"b","text":"B"}]' />`
      const toolGroup = createToolGroupPart([createToolPart('output-available')])
      const parts: GroupedUIPart[] = [
        createTextPart(`${ask('Q1')}\n${ask('Q2')}`),
        toolGroup,
        createTextPart(ask('Q3')),
      ]
      const textProps = (result: ReturnType<typeof mountMessageParts>) =>
        result
          .map(
            (element) => (element as { props: { children: { props: Record<string, unknown> } } }).props.children.props,
          )
          .filter((props) => 'askOffset' in props)

      const done = textProps(mountMessageParts(parts, false, testMessageId, testReasoningTime))
      expect(done.map((props) => props.askOffset)).toEqual([0, 2])
      expect((done[0].messageAsks as { prompt: string }[]).map((a) => a.prompt)).toEqual(['Q1', 'Q2', 'Q3'])
      expect(done[1].messageAsks).toBe(done[0].messageAsks)

      const streaming = textProps(mountMessageParts(parts, true, testMessageId, testReasoningTime))
      expect(streaming.map((props) => props.messageAsks)).toEqual([undefined, undefined])
      expect(done.map((props) => props.hasReply)).toEqual([false, false])

      const replied = mountMessageParts(
        parts,
        false,
        testMessageId,
        testReasoningTime,
        undefined,
        undefined,
        undefined,
        undefined,
        true,
      )
      expect(textProps(replied).map((props) => props.hasReply)).toEqual([true, true])
    })

    it('renders text part', () => {
      const parts: GroupedUIPart[] = [createTextPart('Hello world')]
      const result = mountMessageParts(parts, false, testMessageId, testReasoningTime)

      expect(result).toHaveLength(1)
      expect(result[0]).toBeDefined()
    })

    it('detects text part presence for tool group logic', () => {
      const toolGroup = createToolGroupPart([createToolPart('output-available')])
      const parts: GroupedUIPart[] = [toolGroup, createTextPart('Response text')]
      const result = mountMessageParts(parts, true, testMessageId, testReasoningTime)

      expect(result).toHaveLength(2)
      // Both parts should be rendered
      expect(result[0]).toBeDefined()
      expect(result[1]).toBeDefined()
    })
  })

  describe('delivered files', () => {
    it('merges a run of consecutive deliver_file parts into a single row', () => {
      const parts: GroupedUIPart[] = [
        createDeliveredFilePart('a'),
        createDeliveredFilePart('b'),
        createDeliveredFilePart('c'),
      ]
      const result = mountMessageParts(parts, false, testMessageId, testReasoningTime)
      // Three single-file deliveries collapse to one DeliveredFilesGroup node.
      expect(result).toHaveLength(1)
    })

    /*
     * The shape every other test here uses is `tool-deliver_file`, a STATIC tool part —
     * which is why this went unseen. An MCP server's tool and a Mini App's tool are both
     * `dynamicTool`s, so their part type is `dynamic-tool`, and the predicate that lifted
     * these rows split on the first dash and read `'dynamic'`. The run collected nothing
     * and an empty group rendered: the file never appeared, and neither did the tool.
     */
    it('renders the file a DYNAMIC tool delivered, not an empty row', () => {
      const parts: GroupedUIPart[] = [createDeliveredFilePart('page', 'dynamic-tool')]

      const result = mountMessageParts(parts, false, testMessageId, testReasoningTime)

      expect(result).toHaveLength(1)
      // `appendPart` wraps each element in a keyed div, so the group is the child.
      const wrapper = result[0] as { props: { children: { props: { files: unknown[] } } } }
      expect(wrapper.props.children.props.files).toHaveLength(1)
    })

    /**
     * ⚠ The shape the app's OWN tools actually arrive in. The Pi harness runs in
     * the browser and is the only agent that sees them; it returns every result
     * as `{ content, details }` with the raw output in `details`, and a remote
     * ACP agent forwards the same. Reading `output.deliveredFiles` found nothing,
     * so the document was written to the user's store and announced by the model
     * while no chip was drawn — twice reported from a live build.
     */
    it('renders the file when the harness wraps the output in its envelope', () => {
      const bare = createDeliveredFilePart('приказ', 'dynamic-tool') as unknown as { output: unknown }
      const enveloped = {
        ...(createDeliveredFilePart('приказ', 'dynamic-tool') as unknown as object),
        output: {
          content: [{ type: 'text', text: 'delivered whole file: kb-notes/приказ.doc' }],
          details: bare.output,
        },
      } as unknown as GroupedUIPart

      const result = mountMessageParts([enveloped], false, testMessageId, testReasoningTime)

      expect(result).toHaveLength(1)
      const wrapper = result[0] as { props: { children: { props: { files: unknown[] } } } }
      expect(wrapper.props.children.props.files).toHaveLength(1)
    })

    it('keeps separate rows when a text part interrupts the run', () => {
      const parts: GroupedUIPart[] = [
        createDeliveredFilePart('a'),
        createDeliveredFilePart('b'),
        createTextPart('between'),
        createDeliveredFilePart('c'),
      ]
      const result = mountMessageParts(parts, false, testMessageId, testReasoningTime)
      // [row(a,b), text, row(c)]
      expect(result).toHaveLength(3)
    })
  })

  describe('tool groups', () => {
    it('renders tool group with single tool', () => {
      const toolGroup = createToolGroupPart([createToolPart('output-available')])
      const parts: GroupedUIPart[] = [toolGroup]
      const result = mountMessageParts(parts, false, testMessageId, testReasoningTime)

      expect(result).toHaveLength(1)
      expect(result[0]).toBeDefined()
    })

    it('renders tool group with multiple tools', () => {
      const toolGroup = createToolGroupPart([
        createToolPart('output-available', 'search'),
        createToolPart('output-available', 'fetch_content'),
        createToolPart('output-available', 'get_weather'),
      ])
      const parts: GroupedUIPart[] = [toolGroup]
      const result = mountMessageParts(parts, false, testMessageId, testReasoningTime)

      expect(result).toHaveLength(1)
      expect(result[0]).toBeDefined()
    })

    it('passes isStreaming prop to tool group', () => {
      const toolGroup = createToolGroupPart([createToolPart('output-available')])
      const parts: GroupedUIPart[] = [toolGroup]
      const streamingResult = mountMessageParts(parts, true, testMessageId, testReasoningTime)
      const notStreamingResult = mountMessageParts(parts, false, testMessageId, testReasoningTime)

      expect(streamingResult[0]).toBeDefined()
      expect(notStreamingResult[0]).toBeDefined()
      // Both should render but with different props
    })

    it('correctly identifies last part in message', () => {
      const toolGroup1 = createToolGroupPart([createToolPart('output-available')])
      const toolGroup2 = createToolGroupPart([createToolPart('output-available')])
      const parts: GroupedUIPart[] = [toolGroup1, toolGroup2]
      const result = mountMessageParts(parts, true, testMessageId, testReasoningTime)

      expect(result).toHaveLength(2)
      // Both tool groups should render
      expect(result[0]).toBeDefined()
      expect(result[1]).toBeDefined()
    })

    it('passes hasTextInMessage flag when text part exists', () => {
      const toolGroup = createToolGroupPart([createToolPart('output-available')])
      const parts: GroupedUIPart[] = [toolGroup, createTextPart('Some text')]
      const result = mountMessageParts(parts, true, testMessageId, testReasoningTime)

      expect(result).toHaveLength(2)
    })

    it('does not set hasTextInMessage when only tools exist', () => {
      const toolGroup = createToolGroupPart([createToolPart('output-available')])
      const parts: GroupedUIPart[] = [toolGroup]
      const result = mountMessageParts(parts, true, testMessageId, testReasoningTime)

      expect(result).toHaveLength(1)
    })
  })

  describe('mixed part types', () => {
    it('renders multiple different part types in order', () => {
      const reasoningPart = createReasoningPart('Thinking...')
      const parts: GroupedUIPart[] = [
        createReasoningGroupPart([{ type: 'reasoning', content: reasoningPart, id: 'reasoning-0' }]),
        createToolGroupPart([createToolPart('output-available')]),
        createTextPart('Here is the result'),
      ]
      const result = mountMessageParts(parts, false, testMessageId, testReasoningTime)

      expect(result).toHaveLength(3)
      expect(result[0]).toBeDefined()
      expect(result[1]).toBeDefined()
      expect(result[2]).toBeDefined()
    })

    it('handles complex message with reasoning, tools, and text', () => {
      const reasoningPart = createReasoningPart('Let me search for that')
      const parts: GroupedUIPart[] = [
        createReasoningGroupPart([{ type: 'reasoning', content: reasoningPart, id: 'reasoning-0' }]),
        createToolGroupPart([
          createToolPart('output-available', 'search'),
          createToolPart('output-available', 'fetch_content'),
        ]),
        createTextPart('Based on the search results, I found...'),
      ]
      const result = mountMessageParts(parts, true, testMessageId, testReasoningTime)

      expect(result).toHaveLength(3)
    })

    it('handles message with only reasoning and text (no tools)', () => {
      const reasoningPart = createReasoningPart('Thinking...')
      const parts: GroupedUIPart[] = [
        createReasoningGroupPart([{ type: 'reasoning', content: reasoningPart, id: 'reasoning-0' }]),
        createTextPart('Direct answer'),
      ]
      const result = mountMessageParts(parts, false, testMessageId, testReasoningTime)

      expect(result).toHaveLength(2)
    })
  })

  describe('streaming states', () => {
    it('handles streaming message with incomplete tools', () => {
      const toolGroup = createToolGroupPart([
        createToolPart('output-available'),
        createToolPart('input-streaming'), // Still loading
      ])
      const parts: GroupedUIPart[] = [toolGroup]
      const result = mountMessageParts(parts, true, testMessageId, testReasoningTime)

      expect(result).toHaveLength(1)
    })

    it('handles streaming message with completed tools but no text yet', () => {
      const toolGroup = createToolGroupPart([createToolPart('output-available'), createToolPart('output-available')])
      const parts: GroupedUIPart[] = [toolGroup]
      const result = mountMessageParts(parts, true, testMessageId, testReasoningTime)

      expect(result).toHaveLength(1)
      // Should show loading indicator for next action
    })

    it('handles non-streaming message with all parts complete', () => {
      const parts: GroupedUIPart[] = [
        createToolGroupPart([createToolPart('output-available')]),
        createTextPart('Complete response'),
      ]
      const result = mountMessageParts(parts, false, testMessageId, testReasoningTime)

      expect(result).toHaveLength(2)
    })
  })

  describe('edge cases', () => {
    it('handles tool group with errored tools', () => {
      const toolGroup = createToolGroupPart([createToolPart('output-available'), createToolPart('output-error')])
      const parts: GroupedUIPart[] = [toolGroup]
      const result = mountMessageParts(parts, true, testMessageId, testReasoningTime)

      expect(result).toHaveLength(1)
    })

    it('handles message with only reasoning', () => {
      const reasoningPart = createReasoningPart('Just thinking out loud...')
      const parts: GroupedUIPart[] = [
        createReasoningGroupPart([{ type: 'reasoning', content: reasoningPart, id: 'reasoning-0' }]),
      ]
      const result = mountMessageParts(parts, false, testMessageId, testReasoningTime)

      expect(result).toHaveLength(1)
    })

    it('handles message with only tools (no text or reasoning)', () => {
      const parts: GroupedUIPart[] = [createToolGroupPart([createToolPart('output-available')])]
      const result = mountMessageParts(parts, false, testMessageId, testReasoningTime)

      expect(result).toHaveLength(1)
    })
  })
})

describe('AssistantMessage actions', () => {
  // Fork: AssistantMessage reads the DB (collapse-reasoning), so this upstream
  // test needs a DatabaseProvider + seeded DB the bare render did not supply.
  beforeAll(setupTestDatabase)
  afterAll(teardownTestDatabase)

  it('renders the last-assistant action beside the copy button', () => {
    const message: ThunderboltUIMessage = {
      id: 'assistant-1',
      role: 'assistant',
      parts: [{ type: 'text', text: 'Response' }],
    }

    const Provider = createTestProvider()
    render(
      <Provider>
        <AssistantMessage
          message={message}
          isStreaming={false}
          isLastAssistantMessage
          lastAssistantAction={<button type="button">Share transcript</button>}
        />
      </Provider>,
    )

    const copyButton = screen.getByRole('button', { name: 'Copy message' })
    const shareButton = screen.getByRole('button', { name: 'Share transcript' })
    expect(copyButton.parentElement).toBe(shareButton.parentElement)

    cleanup()
  })
})

describe('Office activity during a streaming reply', () => {
  const writing: ToolUIPart = {
    type: 'tool-run_office_script',
    toolCallId: 'office',
    state: 'input-streaming',
    input: undefined,
  }
  const running: ToolUIPart = { ...writing, state: 'input-available', input: {} }
  const search: ToolUIPart = { type: 'tool-search', toolCallId: 'search', state: 'input-available', input: {} }
  const saved: ToolUIPart = {
    ...running,
    toolCallId: 'saved',
    state: 'output-available',
    output: { ok: true, files: [createdReport('f1')], logs: '' },
  }
  it('keeps an expanded tool group focused when a later save folds a preceding chip', async () => {
    const parts = [saved, createTextPart('Checking the report.'), search]
    const reply = (parts: ThunderboltUIMessage['parts']) => (
      <ContentViewProvider>
        <AssistantMessage message={{ id: 'office', role: 'assistant', parts }} isStreaming />
      </ContentViewProvider>
    )
    const { rerender } = render(reply(parts))
    await act(async () => void (await getClock().runAllAsync()))
    const trigger = screen.getByTestId('tool-status').closest('button')!
    fireEvent.click(trigger)
    trigger.focus()
    expect(trigger).toHaveAttribute('aria-expanded', 'true')

    rerender(
      reply([
        ...parts,
        {
          ...saved,
          toolCallId: 'resave',
          output: { ok: true, files: [createdReport('f2')] },
        },
      ]),
    )
    await act(async () => void (await getClock().runAllAsync()))
    expect(screen.getByTestId('tool-status').closest('button')).toHaveAttribute('aria-expanded', 'true')
    expect(document.activeElement).toBe(trigger)
  })

  const scenarios: [string, ThunderboltUIMessage['parts']][] = [
    ['text followed by a tool whose input is streaming', [createTextPart('Working.'), writing]],
    [
      'a completed search after two unfinished calls',
      [search, writing, { ...search, toolCallId: 'done', state: 'output-available', output: {} }],
    ],
    ['a file chip after a still-running call', [running, saved]],
    ['text after a still-running call', [running, createTextPart('Working.')]],
  ]
  it.each(scenarios)('shows Creating file… for %s', async (_, parts) => {
    render(
      <ContentViewProvider>
        <AssistantMessage message={{ id: 'office', role: 'assistant', parts }} isStreaming />
      </ContentViewProvider>,
    )
    await act(async () => void (await getClock().runAllAsync()))
    expect(screen.getByRole('button', { name: 'Creating file…' })).toBeVisible()
    expect(screen.queryByText(/Completed/)).toBeNull()
  })
})

it('keeps a finished office run as a step, with the chips of its files after the group', async () => {
  const message: ThunderboltUIMessage = {
    id: 'office',
    role: 'assistant',
    parts: [
      {
        type: 'tool-run_office_script',
        toolCallId: 'office-call',
        state: 'output-available',
        input: { script: 'saveFile()' },
        output: { ok: true, files: [createdReport('f1')], logs: '' },
      },
      { type: 'text', text: 'Done' },
    ],
  }
  const { container } = render(
    <ContentViewProvider>
      <AssistantMessage message={message} isStreaming={false} />
    </ContentViewProvider>,
  )
  await act(async () => void (await getClock().runAllAsync()))

  const group = screen.getByText(/Completed 1 step/).closest('.tool-invocation-card')
  expect(group).not.toBeNull()
  expect(group?.textContent).not.toContain('report.docx')
  expect(container.textContent).toContain('report.docx')

  fireEvent.click(screen.getByText(/Completed 1 step/))
  await act(async () => void (await getClock().runAllAsync()))
  // Fork: the step list names this tool itself rather than title-casing its wire
  // name — "Run Office Script" in the middle of a Russian conversation is the
  // wire name showing through. The source string is the id; the catalogue carries
  // the register ("Работаю с документом").
  // See src/fork/integrations/tool-display-descriptions.ts.
  expect(group?.textContent).toContain('Office file')
  cleanup()
})

it('passes message streaming lifecycle to the real text renderer', () => {
  const text = 'Full response. '.repeat(100)
  const parts: GroupedUIPart[] = [{ type: 'text', text, state: 'streaming' }]
  const { container, rerender } = render(<>{mountMessageParts(parts, true, 'stream', {})}</>)
  expect(container.textContent).toBe('')
  act(() => getClock().tick(48))
  expect(container.textContent!.length).toBeGreaterThan(0)
  expect(container.textContent!.length).toBeLessThan(text.length)
  rerender(<>{mountMessageParts(parts, false, 'stream', {})}</>)
  expect(container.textContent).toBe(text.trim())
})

// Fork: AssistantMessage reads the DB (collapse-reasoning), so this upstream test
// needs a DatabaseProvider and a seeded DB that its bare render did not supply.
describe('ACP compaction row', () => {
  beforeAll(setupTestDatabase)
  afterAll(teardownTestDatabase)

  it('renders an ACP compaction row between the surrounding assistant text', () => {
    const message: ThunderboltUIMessage = {
      id: 'remote',
      role: 'assistant',
      parts: [
        { type: 'text', text: 'Before compaction' },
        {
          type: 'data-acp-compaction',
          id: 'event',
          data: { agentId: 'agent', sessionId: 's', compactionId: 'c', status: 'completed' },
        },
        { type: 'text', text: 'After compaction' },
      ],
    }
    const Provider = createTestProvider()
    const { container } = render(
      <Provider>
        <ContentViewProvider>
          <AssistantMessage message={message} isStreaming={false} />
        </ContentViewProvider>
      </Provider>,
    )
    expect(container.textContent).toContain('Before compactionCompactedAfter compaction')
    cleanup()
  })
})

describe('ui:// canvas dispatch', () => {
  beforeAll(setupTestDatabase)
  afterAll(teardownTestDatabase)

  it('renders a ui:// canvas part as a chip, not an inline artifact card', () => {
    const parts = [
      {
        type: 'tool-canvas',
        toolCallId: 'tc-1',
        state: 'output-available',
        output: { uiResource: { uri: 'ui://pnl/x', mimeType: 'text/html', html: '<title>Board</title>' } },
      },
    ]
    const message = { id: 'm', role: 'assistant', parts } as never
    const Provider = createTestProvider()
    render(
      <Provider>
        <ContentViewProvider>
          <CanvasRegistryProvider messages={[message]} threadId="t1">
            <AssistantMessage message={message} isStreaming={false} />
          </CanvasRegistryProvider>
        </ContentViewProvider>
      </Provider>,
    )
    // The chip shows the derived title (whatever its current open/ready/updated
    // wording); no sandboxed inline artifact iframe is mounted for it.
    expect(screen.getByText(/Board/)).toBeTruthy()
    expect(screen.queryByTitle('Board')).toBeNull() // SandboxedHtmlFrame passes title as iframe title; absent inline
  })
})
