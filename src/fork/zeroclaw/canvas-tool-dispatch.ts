/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt live-test). See ./FORK.md — do not upstream. */

import type { HttpClient } from '@/lib/http'
import { getAvailableTools } from '@/lib/tools'
import type { ToolConfig } from '@/types'

import { canvasJsonRpcErrors } from './canvas-errors'

export type CanvasToolCall = { name: string; args: unknown }

export type CanvasToolResult =
  | { ok: true; output: unknown }
  | { ok: false; code: number; message: string }

export type CanvasToolDeps = {
  /**
   * The toolset this call may reach. The channel supplies
   * {@link canvasToolset}; a test supplies its own and needs no database.
   */
  loadTools: () => Promise<ToolConfig[]>
}

/**
 * The toolset a page may reach: the same one the send builds, minus what only a
 * model's turn can supply.
 *
 * ⚠ `context`, `sourceCollector` and `priorSources` are deliberately absent. The
 * toolset itself is unchanged — `getAvailableTools` reads the same rows from the
 * database when no context is handed in (`src/lib/tools.ts:55-63`) — but two things
 * are lost and are worth naming: `[Source N]` numbering goes into a collector nobody
 * reads, and without `intake` the page channel is unavailable, so a tool cannot hand a
 * rendered page back. Both belong to a model's turn, and there is no model in this call.
 */
export const canvasToolset =
  (httpClient: HttpClient, chatThreadId?: string) => (): Promise<ToolConfig[]> =>
    getAvailableTools(httpClient, undefined, undefined, undefined, { chatThreadId })

/**
 * Run one tool on behalf of a page the agent drew.
 *
 * Why this exists at all: a canvas action normally rides to the agent as a chat turn,
 * and for a `ui://` resource an ACP server performs the gated dispatch on the far side.
 * The built-in agent has no such server — it runs in the browser — so a page's
 * `tools/call` has no receiver, and the request would be answered `TOOL_FAILED` by the
 * no-hang sweep. This is that receiver.
 *
 * ⚠ The page is the MODEL's own output, not a third party: everything it can name here,
 * the model could have called itself in its own turn. So there is no permission gate,
 * and the lookup below is the only boundary — and a truthful one, since it can only
 * find what this build and these settings actually offer.
 *
 * ⚠⚠ That argument holds EXACTLY while the toolset is `getAvailableTools`, which the
 * built-in agent runs without asking anyone. It does NOT extend to Mini App tools:
 * those have a real gate — `requestMiniAppApproval` blocks until the user answers
 * (`src/mini-apps/mini-app-approval.ts:64`) — so reaching them from here would bypass a
 * gate that exists, not one that does not. If this ever dispatches a Mini App tool, it
 * must go through that approval first.
 */
export const dispatchCanvasTool = async (
  call: CanvasToolCall,
  deps: CanvasToolDeps,
): Promise<CanvasToolResult> => {
  const tools = await deps.loadTools()

  const config = tools.find((tool) => tool.name === call.name)
  if (!config) {
    return {
      ok: false,
      code: canvasJsonRpcErrors.NO_SUCH_TOOL.code,
      message: `${canvasJsonRpcErrors.NO_SUCH_TOOL.message}: ${call.name}`,
    }
  }

  const parsed = config.parameters.safeParse(call.args)
  if (!parsed.success) {
    return {
      ok: false,
      code: canvasJsonRpcErrors.BAD_ARGUMENTS.code,
      message: `${canvasJsonRpcErrors.BAD_ARGUMENTS.message}: ${parsed.error.message}`,
    }
  }

  try {
    // ⚠ `config.execute` directly, NOT through `createToolset`. That wrapper adds
    // deduplication only when a cache is handed in (`src/lib/tools.ts:226`) and there is
    // none here, so it would add nothing — and the AI SDK's `Tool.execute` it produces
    // is an optional member whose `options` argument is required, which does not fit a
    // call with no model behind it. `ToolConfig.execute`'s own `options` is optional.
    // `toModelOutput` is likewise skipped: it shapes a result for the MODEL to read, and
    // this result goes to the page.
    return { ok: true, output: await config.execute(parsed.data) }
  } catch (error) {
    return {
      ok: false,
      code: canvasJsonRpcErrors.TOOL_FAILED.code,
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Run the call and answer the frame — the whole of what the controller does for a
 * `render_html` page, kept out of the controller so it is testable without a React
 * provider harness.
 *
 * ⚠ Answers through the frame's own `post`, and does NOT register a pending entry.
 * The pending map and `resolversRef` are freed together (`canvas-action-channel.tsx`
 * `:120`, `:205`, `:231`), all three paths driven by `pending`, so registering one
 * without the other would leak an entry for the life of the session. Nothing else
 * needs them here: the answer is produced in this process, not recovered from the
 * transcript. The no-hang sweep and the reload rejection both walk `pending`, so a
 * call that never enters it is neither swept nor answered twice.
 */
export const answerCanvasToolCall = async (
  call: CanvasToolCall & { jsonRpcId: string | number },
  deps: CanvasToolDeps,
  post: (message: unknown) => void,
  build: {
    result: (id: string | number, output: unknown) => unknown
    error: (id: string | number, code: number, message: string) => unknown
  },
): Promise<void> => {
  const outcome = await dispatchCanvasTool(call, deps)
  post(
    outcome.ok
      ? build.result(call.jsonRpcId, outcome.output)
      : build.error(call.jsonRpcId, outcome.code, outcome.message),
  )
}
