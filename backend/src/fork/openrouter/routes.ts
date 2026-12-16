/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { Auth } from '@/auth/elysia-plugin'
import { createAuthMacro } from '@/auth/elysia-plugin'
import { safeErrorHandler } from '@/middleware/error-handling'
import { Elysia, type AnyElysia } from 'elysia'

const allowedMethods = new Set(['GET', 'POST', 'OPTIONS'])
const bodylessMethods = new Set(['GET', 'OPTIONS'])
const failoverStatuses = new Set([401, 402, 429])
const COOLDOWN_MS = 60_000
const REFILL_WINDOW_MS = 60_000

const textResponse = (status: number, body: string, headers: Record<string, string> = {}): Response =>
  new Response(body, { status, headers: { 'Content-Type': 'text/plain', ...headers } })

const parseKeys = (raw: string | undefined): string[] =>
  (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

export type CreateOpenrouterRoutesOptions = {
  auth: Auth
  fetchFn?: typeof fetch
  rateLimit?: AnyElysia
  /** Override the key pool. Defaults to `OPENROUTER_API_KEYS` (comma-separated). */
  apiKeys?: string[]
  /** Override the upstream base URL. Defaults to `OPENROUTER_BASE_URL` or openrouter.ai. */
  baseUrl?: string
  /** Per-user requests/minute. Defaults to `OPENROUTER_FREE_RPM` or 10. */
  freeRpm?: number
  /** Injectable clock for deterministic tests. */
  now?: () => number
  /** Optional OpenRouter attribution headers. */
  referer?: string
  title?: string
  /**
   * Whether to ask the upstream for token usage on a streaming chat completion.
   * Defaults to `MANAGED_UPSTREAM_STREAM_USAGE` (anything but `0`/`false`), i.e. on.
   */
  streamUsage?: boolean
}

/**
 * Free-tier OpenRouter proxy: injects a server-side key (rotating across a pool
 * on rate-limit), throttles per authenticated user, and streams the response.
 * System `openrouter` models point their baseURL at `${cloudUrl}/openrouter`.
 */
export const createOpenrouterRoutes = (options: CreateOpenrouterRoutesOptions) => {
  const { auth, rateLimit } = options
  const fetchFn = options.fetchFn ?? globalThis.fetch
  const now = options.now ?? Date.now
  /*
   * New names, old ones kept as fallbacks. A rename cannot be a cut: the pilot
   * is already deployed with `OPENROUTER_*` in its environment, and renaming
   * without a fallback would leave it without a key — which surfaces as "the
   * model stopped answering", with not one line saying why.
   */
  const env = (next: string, legacy: string): string | undefined => process.env[next] ?? process.env[legacy]
  const keys = options.apiKeys ?? parseKeys(env('MANAGED_UPSTREAM_API_KEYS', 'OPENROUTER_API_KEYS'))
  const baseUrl = (
    options.baseUrl ??
    env('MANAGED_UPSTREAM_BASE_URL', 'OPENROUTER_BASE_URL') ??
    'https://openrouter.ai/api/v1'
  ).replace(/\/$/, '')
  const freeRpm = options.freeRpm ?? Number(env('MANAGED_UPSTREAM_RPM', 'OPENROUTER_FREE_RPM') ?? '10')
  const streamUsage = options.streamUsage ?? !['0', 'false'].includes(process.env.MANAGED_UPSTREAM_STREAM_USAGE ?? '')
  const referer = options.referer ?? process.env.OPENROUTER_REFERER
  const title = options.title ?? process.env.OPENROUTER_TITLE ?? 'Thunderbolt'

  // In-memory state (single backend instance — see spec limitations).
  const cooldownUntil = new Map<string, number>()
  const buckets = new Map<string, { tokens: number; last: number }>()
  let roundRobin = 0
  let lastSweep = now()

  /** Round-robin over the FULL key pool, then drop keys still in cooldown — so
   *  the rotation index maps to stable per-key ordering regardless of which
   *  keys are currently cooling down. */
  const rotateAvailable = (): string[] => {
    if (keys.length === 0) return []
    const t = now()
    const start = roundRobin++ % keys.length
    return keys.map((_, i) => keys[(start + i) % keys.length]).filter((k) => (cooldownUntil.get(k) ?? 0) <= t)
  }

  const takeToken = (userId: string): boolean => {
    const cap = Math.max(1, freeRpm)
    const perMs = cap / REFILL_WINDOW_MS
    const t = now()
    // Bound memory on a public demo: a bucket untouched for a full refill window
    // has returned to cap and carries no state — sweep those out periodically so
    // the map tracks only recently-active users, not every anonymous visitor.
    if (t - lastSweep >= REFILL_WINDOW_MS) {
      for (const [uid, bk] of buckets) {
        if (t - bk.last >= REFILL_WINDOW_MS) buckets.delete(uid)
      }
      lastSweep = t
    }
    const b = buckets.get(userId) ?? { tokens: cap, last: t }
    b.tokens = Math.min(cap, b.tokens + (t - b.last) * perMs)
    b.last = t
    if (b.tokens < 1) {
      buckets.set(userId, b)
      return false
    }
    b.tokens -= 1
    buckets.set(userId, b)
    return true
  }

  const buildHeaders = (request: Request): Headers => {
    const headers = new Headers()
    request.headers.forEach((value, key) => {
      const lower = key.toLowerCase()
      if (lower === 'authorization' || lower === 'host' || lower === 'cookie' || lower === 'connection') return
      headers.set(key, value)
    })
    if (referer) headers.set('HTTP-Referer', referer)
    if (title) headers.set('X-Title', title)
    return headers
  }

  /**
   * Ask the upstream for token usage, because nothing else on this path does.
   *
   * Upstream's own managed lane asks for it from a server-side model description
   * (`supportsStreamUsage` in `inference/managed-models.ts`). This lane has no such
   * description — it forwards the client's body — and the client does not ask either:
   * `@ai-sdk/openai-compatible` only sends `stream_options` when built with
   * `includeUsage`, which nothing in the app passes. Without the field an
   * OpenAI-compatible server streams no `usage`, the client never records a thread's
   * context size, and the context indicator stays dark forever with no error anywhere.
   *
   * Narrow on purpose:
   * - only `/chat/completions`, because this handler forwards every path and
   *   embellishing somebody else's request is not ours to do;
   * - only a declared-JSON body that actually parses — anything else is forwarded
   *   byte for byte, since a body we cannot read is a body we must not rewrite;
   * - never over a `stream_options` the client set itself.
   *
   * ⚠ The rewritten body has a new length, and `buildHeaders` copies the inbound
   * `content-length`: left in place it describes the old body and the upstream
   * request fails. It is dropped, and `fetch` sets the right one.
   */
  const withStreamUsage = (subpath: string, body: ArrayBuffer | null, headers: Headers): ArrayBuffer | null => {
    if (!streamUsage || !body || subpath !== '/chat/completions') return body
    if (!(headers.get('content-type') ?? '').includes('json')) return body
    let parsed: unknown
    try {
      parsed = JSON.parse(new TextDecoder().decode(body))
    } catch {
      return body
    }
    if (typeof parsed !== 'object' || parsed === null) return body
    const payload = parsed as { stream?: unknown; stream_options?: unknown }
    if (payload.stream !== true || payload.stream_options !== undefined) return body
    headers.delete('content-length')
    return new TextEncoder().encode(JSON.stringify({ ...payload, stream_options: { include_usage: true } }))
      .buffer as ArrayBuffer
  }

  const streamBack = (upstream: Response): Response => {
    const responseHeaders = new Headers()
    upstream.headers.forEach((value, key) => {
      const lower = key.toLowerCase()
      if (lower === 'transfer-encoding' || lower === 'connection') return
      responseHeaders.set(key, value)
    })
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    })
  }

  const proxy = async (request: Request, wildcard: string, userId: string): Promise<Response> => {
    const method = request.method.toUpperCase()
    if (!allowedMethods.has(method)) return textResponse(405, 'Method not allowed')
    if (keys.length === 0) return textResponse(503, 'OpenRouter provider not configured')

    // Pick keys before spending a throttle token, so a global cooldown storm
    // doesn't also drain the user's per-minute budget for a request that 429s.
    const ordered = rotateAvailable()
    if (ordered.length === 0) return textResponse(429, 'All keys rate-limited', { 'Retry-After': '60' })
    if (!takeToken(userId)) return textResponse(429, 'Rate limit exceeded', { 'Retry-After': '60' })

    const subpath = wildcard.startsWith('/') ? wildcard : `/${wildcard}`
    const search = new URL(request.url).search
    const upstreamUrl = `${baseUrl}${subpath}${search}`
    // Buffer the body so it can be re-sent to the next key on failover
    // (request streams are one-shot). Chat bodies are small.
    const buffered = bodylessMethods.has(method) ? null : await request.arrayBuffer()
    const headers = buildHeaders(request)
    const body = withStreamUsage(subpath, buffered, headers)

    for (const key of ordered) {
      headers.set('Authorization', `Bearer ${key}`)
      const upstream = await fetchFn(upstreamUrl, {
        method,
        headers,
        body,
        redirect: 'manual',
        decompress: false,
      } as RequestInit & { decompress: boolean })

      if (failoverStatuses.has(upstream.status)) {
        cooldownUntil.set(key, now() + COOLDOWN_MS)
        await upstream.body?.cancel()
        continue
      }
      return streamBack(upstream)
    }
    // Every available key we tried failed over — always 429 (never surface a
    // 401/402 as "rate-limited"), so the client's Retry-After is meaningful.
    return textResponse(429, 'All keys rate-limited', { 'Retry-After': '60' })
  }

  /*
   * Two paths, one state.
   *
   * `/managed` is the honest name: this lane has long served any OpenAI-compatible
   * deployment upstream, not just OpenRouter. `/openrouter` stays as an alias
   * because it is baked into ALREADY INSTALLED clients — a system model's
   * `baseURL` is assembled on their side (`src/ai/fetch.ts`), so retiring the old
   * path would leave the pilot without a model until everyone reinstalls.
   *
   * Both paths reach one `proxy` closed over shared key rotation and throttle
   * buckets. Two Elysia instances would mean two independent states, i.e. twice
   * the rate limit for whoever knows both addresses.
   */
  return new Elysia()
    .onError(safeErrorHandler)
    .use(createAuthMacro(auth))
    .guard({ auth: true }, (g) => {
      // The handler is written inline and the branches are not collapsed into
      // one variable — both because of Elysia's inference: `rateLimit ? g.use(…) : g`
      // yields a union of two different types that `.all` can no longer be
      // called on, and an extracted function does not match the inferred
      // context type.
      if (rateLimit) {
        return g
          .use(rateLimit)
          .all('/managed/*', (ctx) => proxy(ctx.request, ctx.params['*'] ?? '', ctx.user.id), { parse: 'none' })
          .all('/openrouter/*', (ctx) => proxy(ctx.request, ctx.params['*'] ?? '', ctx.user.id), { parse: 'none' })
      }
      return g
        .all('/managed/*', (ctx) => proxy(ctx.request, ctx.params['*'] ?? '', ctx.user.id), { parse: 'none' })
        .all('/openrouter/*', (ctx) => proxy(ctx.request, ctx.params['*'] ?? '', ctx.user.id), { parse: 'none' })
    })
}
