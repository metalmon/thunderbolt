/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md / CLAUDE.md: additive fork surface). */

/**
 * The context window a deployment's own endpoint reports, so the operator does not have
 * to type a number.
 *
 * The backend cannot reach a client's `localhost`, but it can reach what the deployment
 * serves — a perimeter gateway, or a `llama-server` on the same network. Where a catalog
 * row names such an endpoint, we ask it the way the client would and ship the answer in
 * `/config`.
 *
 * Why this is worth doing rather than demanding a number: a stated window is a promise
 * about a server the operator does not control minute to minute. Get it too high and the
 * compaction budget overshoots and the turn fails; too low and the model is throttled for
 * no reason. And pinning the window on `llama-server` itself costs an eightfold collapse
 * in generation speed (`--fit` against `-c`, measured in dev1C), so the honest number
 * only exists at the endpoint.
 *
 * Three rules, all of them from the spec's decision 6:
 *
 * - **A stated window wins.** An operator who typed one may be pinning deliberately, so a
 *   row that already has a number is never probed and never overwritten.
 * - **An unreachable endpoint contributes nothing and fails nothing.** `/config` is served
 *   regardless; the row keeps whatever it had.
 * - **At most one probe per endpoint per five minutes.** `/config` is unauthenticated, so
 *   without a cache any caller could turn one request into an outbound flood — the same
 *   reason the catalog itself is parsed at route construction rather than per request.
 */

import {
  defaultModelId,
  defaultModelImageSupport,
  defaultModels,
  defaultModelsVersion,
  type SharedModel,
} from '@shared/defaults/models'

import { parseDeploymentModels, reportUnknownWindows } from './deployment-models'

/** Fetches an endpoint and parses the body as JSON. Rejects on a transport failure. */
export type WindowProbe = (url: string) => Promise<unknown>

/** Discovered windows, keyed `${baseUrl}|${model}`. */
export type DiscoveredWindows = ReadonlyMap<string, number>

const cacheMs = 300_000

const positiveInt = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined

/**
 * Read `data[].id` and its window.
 *
 * `context_length` is what the OpenAI-compatible catalogs report; `max_context_length` is
 * LM Studio's own spelling, and a gateway may proxy either. A body that is not this shape
 * at all — a reverse proxy's HTML, an error envelope — yields nothing rather than throwing
 * inside a `/config` request.
 */
const readWindows = (body: unknown): Map<string, number> => {
  const found = new Map<string, number>()
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return found
  }
  const listed = (body as { data?: unknown }).data
  if (!Array.isArray(listed)) {
    return found
  }
  for (const entry of listed) {
    if (typeof entry !== 'object' || entry === null) {
      continue
    }
    const { id, context_length: contextLength, max_context_length: maxContextLength } = entry as Record<string, unknown>
    const window = positiveInt(contextLength) ?? positiveInt(maxContextLength)
    if (typeof id === 'string' && id !== '' && window !== undefined) {
      found.set(id, window)
    }
  }
  return found
}

const fetchJson: WindowProbe = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) })
  return response.json()
}

/**
 * A discovery function with its own five-minute cache, one entry per endpoint.
 *
 * Returns an empty map rather than throwing: every endpoint is isolated, so one gateway
 * that is down cannot take the windows of the others with it.
 */
export const createWindowDiscovery = (probe: WindowProbe = fetchJson) => {
  const cache = new Map<string, { expires: number; windows: Promise<Map<string, number>> }>()

  const forEndpoint = (baseUrl: string): Promise<Map<string, number>> => {
    const cached = cache.get(baseUrl)
    if (cached && cached.expires > Date.now()) {
      return cached.windows
    }
    const windows = (async () => {
      try {
        return readWindows(await probe(`${baseUrl}/models`))
      } catch (error) {
        /* A FAILURE IS CACHED TOO, for the same five minutes. Dropping the entry here
         * looked tidy and was the opposite: `/config` is unauthenticated, so an
         * unreachable gateway would then mean one fresh outbound probe — and one fresh
         * log line — per incoming request. That is an amplifier, and this cache exists
         * to prevent exactly it. */
        console.warn(
          `[models] Could not read context windows from ${baseUrl}: ${error instanceof Error ? error.message : error}`,
        )
        return new Map<string, number>()
      }
    })()
    // Infinity until it settles, so concurrent requests share one probe rather than
    // racing to start several.
    cache.set(baseUrl, { expires: Infinity, windows })
    void windows.then(() => {
      const current = cache.get(baseUrl)
      if (current?.windows === windows) {
        current.expires = Date.now() + cacheMs
      }
    })
    return windows
  }

  return async (rows: readonly SharedModel[]): Promise<DiscoveredWindows> => {
    const endpoints = [
      ...new Set(rows.filter((row) => row.url && row.contextWindow === null).map((row) => row.url as string)),
    ]
    const discovered = new Map<string, number>()
    await Promise.all(
      endpoints.map(async (baseUrl) => {
        for (const [model, window] of await forEndpoint(baseUrl)) {
          discovered.set(`${baseUrl}|${model}`, window)
        }
      }),
    )
    return discovered
  }
}

/** What the deployment's own endpoint says about one catalog row, right now. */
export type ModelFact = {
  /** The name the server answers to — a row's `model`, not its id. */
  model: string
  /** Whether the server is serving it at all. False is not a reason to drop the row. */
  present: boolean
  contextWindow: number | null
  /** Empty means the server reported no levels, which is a control the client must NOT draw. */
  reasoningEfforts: string[]
}

/** Facts for the lane's rows, keyed by the catalog row's own id. */
export type ModelFacts = Readonly<Record<string, ModelFact>>

/** One model's measured properties, or nothing when the server did not describe it. */
type Measured = { contextWindow: number | null; reasoningEfforts: string[] }

/**
 * The server's root, given the lane's base.
 *
 * `/props` sits ABOVE the OpenAI-compatible prefix, so the `/v1` tail is cut explicitly
 * rather than left to `fetch` to normalise a `..` — a normalisation that is a property of
 * the caller, not of the contract, and would be a silent 404 the day it changes.
 */
const laneRoot = (baseUrl: string): string => baseUrl.replace(/\/v1$/, '')

/** Read `n_ctx` and the effort ladder out of one `/props` answer. */
const readProps = (body: unknown): Measured => {
  const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
  const generation = record.default_generation_settings
  const nCtx =
    typeof generation === 'object' && generation !== null
      ? positiveInt((generation as { n_ctx?: unknown }).n_ctx)
      : undefined
  const caps = record.chat_template_caps
  const levels =
    typeof caps === 'object' && caps !== null
      ? (caps as { reasoning_effort_levels?: unknown }).reasoning_effort_levels
      : undefined
  return {
    contextWindow: nCtx ?? null,
    reasoningEfforts: Array.isArray(levels) ? levels.filter((level): level is string => typeof level === 'string') : [],
  }
}

/**
 * What the deployment's own endpoint says about the lane's models.
 *
 * The lane's rows name no `url` of their own — the address is the deployment's, known to
 * the backend alone — so this takes it as an argument instead of reading it off the row,
 * which is what separates it from `createWindowDiscovery` next door.
 *
 * Three answers, deliberately distinct:
 *
 * - the endpoint answered and serves the model: measured values, `present: true`;
 * - the endpoint answered and does not serve it: `present: false`, and the LAST measured
 *   window is kept — a model that is merely unloaded may come back, and forgetting a
 *   measurement because of a restart buys nothing;
 * - the endpoint did not answer: nothing is published at all, so the client keeps
 *   whatever it had. "Could not ask" and "the answer is no" are not the same fact.
 *
 * Cached for the same five minutes and for the same reason as the neighbour: `/config` is
 * unauthenticated, so an uncached probe would let any caller drive an outbound flood.
 */
export const createLaneFacts = (probe: WindowProbe = fetchJson, now: () => number = Date.now) => {
  const cache = new Map<string, { expires: number; measured: Promise<Map<string, Measured> | null> }>()
  const lastWindow = new Map<string, number>()

  const forEndpoint = (baseUrl: string, models: string[]): Promise<Map<string, Measured> | null> => {
    const key = `${baseUrl}|${models.join(',')}`
    const cached = cache.get(key)
    if (cached && cached.expires > now()) {
      return cached.measured
    }
    const measured = (async () => {
      try {
        const listed = await probe(`${baseUrl}/models`)
        const served = new Set(
          (Array.isArray((listed as { data?: unknown })?.data) ? (listed as { data: unknown[] }).data : [])
            .map((entry) => (typeof entry === 'object' && entry !== null ? (entry as { id?: unknown }).id : undefined))
            .filter((id): id is string => typeof id === 'string'),
        )
        /* Asked all at once and guarded one by one. `autoload=false` lets an unloaded
         * model refuse while its neighbours answer, so one refusal must not void the
         * set; and sequential probes would make `/config` — unauthenticated, on the
         * boot path — wait the timeout once per model rather than once in total. */
        const found = new Map<string, Measured>()
        await Promise.all(
          models
            .filter((model) => served.has(model))
            .map(async (model) => {
              const url = `${laneRoot(baseUrl)}/props?model=${encodeURIComponent(model)}&autoload=false`
              try {
                found.set(model, readProps(await probe(url)))
              } catch (error) {
                console.warn(
                  `[models] Could not read properties of ${model}: ${error instanceof Error ? error.message : error}`,
                )
                found.set(model, { contextWindow: null, reasoningEfforts: [] })
              }
            }),
        )
        return found
      } catch (error) {
        /* Cached as a failure for the full period, exactly as the neighbour caches one:
         * dropping the entry would turn an unreachable endpoint into one outbound probe
         * and one log line per incoming request. */
        console.warn(
          `[models] Could not read model facts from ${baseUrl}: ${error instanceof Error ? error.message : error}`,
        )
        return null
      }
    })()
    cache.set(key, { expires: Infinity, measured })
    void measured.then(() => {
      const current = cache.get(key)
      if (current?.measured === measured) {
        current.expires = now() + cacheMs
      }
    })
    return measured
  }

  return async (baseUrl: string, rows: readonly SharedModel[]): Promise<ModelFacts> => {
    const laneRows = rows.filter((row) => row.provider === 'managed')
    if (laneRows.length === 0 || !baseUrl) {
      return {}
    }
    const measured = await forEndpoint(baseUrl, [...new Set(laneRows.map((row) => row.model))])
    if (!measured) {
      return {}
    }
    const facts: Record<string, ModelFact> = {}
    for (const row of laneRows) {
      const found = measured.get(row.model)
      if (found?.contextWindow !== null && found?.contextWindow !== undefined) {
        lastWindow.set(row.model, found.contextWindow)
      }
      facts[row.id] = {
        model: row.model,
        present: found !== undefined,
        contextWindow: found?.contextWindow ?? lastWindow.get(row.model) ?? null,
        reasoningEfforts: found?.reasoningEfforts ?? [],
      }
    }
    return facts
  }
}

export type DeploymentModelsPayload = {
  version: number
  defaultModelId: string
  data: readonly SharedModel[]
  imageSupport: typeof defaultModelImageSupport
  /**
   * Live measurements, deliberately OUTSIDE the versioned set.
   *
   * The set's version is `bundled + 1` and constant for a build, so a device that has
   * already applied it never sees changed content. Measured values change on their own —
   * a restarted server, a different `n_ctx` — so inside the set they would reach exactly
   * nobody. The client reads these per boot instead and merges them in memory.
   */
  modelFacts: ModelFacts
}

/**
 * The `defaults.models` payload `/config` serves, windows and all.
 *
 * Built here rather than in the route so the whole decision — parse, discover, merge,
 * report — lives on the fork's own surface and the route keeps one import and one call.
 *
 * Returns a function, not a value, and that is the point of the shape: the catalog is
 * parsed ONCE at construction (`/config` is unauthenticated, so parsing per request would
 * let any caller drive the log volume), while the windows are read per request behind the
 * five-minute cache so a gateway restarted with a different window is picked up without
 * restarting the backend.
 *
 * A discovered window only ever fills a `null`. An operator who stated one may be pinning
 * deliberately, and silently replacing their number would undo a decision they paid
 * throughput for.
 */
export const createDeploymentModelsPayload = ({
  raw,
  version,
  bundledVersion = defaultModelsVersion,
  probe,
  laneBaseUrl,
}: {
  raw: string
  version: string
  bundledVersion?: number
  probe?: WindowProbe
  /** The lane's upstream. Defaults to the same variable the lane itself reads. */
  laneBaseUrl?: string
}): (() => Promise<DeploymentModelsPayload>) => {
  const deployment = parseDeploymentModels({ raw, version, bundledVersion })
  const discover = createWindowDiscovery(probe)
  const facts = createLaneFacts(probe)
  /* The address is deployment configuration and arrives from settings. Reading the
   * environment here as well would give this module an address nobody passed it: a
   * fixture with a `managed` row would fire a real request at whatever the developer's
   * .env holds, and the legacy OpenRouter fallback would aim the props probe at
   * openrouter.ai. With no address it is inert, which is the right default. */
  const lane = (laneBaseUrl ?? '').replace(/\/$/, '')
  const bundled: DeploymentModelsPayload = {
    version: defaultModelsVersion,
    defaultModelId,
    data: defaultModels,
    imageSupport: defaultModelImageSupport,
    modelFacts: {},
  }
  if (!deployment) {
    return async () => bundled
  }
  let lastReported: string | undefined
  return async () => {
    const windows = await discover(deployment.data)
    const data = deployment.data.map((row) =>
      row.contextWindow === null && row.url
        ? { ...row, contextWindow: windows.get(`${row.url}|${row.model}`) ?? null }
        : row,
    )
    /* Reported when the answer CHANGES, not per request: the same reasoning as the cache
     * above. A row that stays windowless is worth one line, not one line per caller. */
    const unknown = data
      .filter((row) => row.url && row.contextWindow === null)
      .map((row) => `${row.url}|${row.model}`)
      .join(',')
    if (unknown !== lastReported) {
      lastReported = unknown
      reportUnknownWindows(data)
    }
    return {
      version: deployment.version,
      /* The default model id comes from the published set: the bundled constant names a
       * row that set does not contain. */
      defaultModelId: data[0]?.id ?? defaultModelId,
      data,
      /*
       * The deployment's own declarations LAST, so they win: the bundled map is keyed by
       * the bundled rows' ids and says nothing about a published row, while an operator
       * declaring `imageSupport` on a row is stating a fact about the endpoint they run.
       * Before this the bundled map was published on both paths, so a deployment row
       * could never be declared image-capable at all and the agent silently got a note
       * instead of the page.
       */
      imageSupport: { ...defaultModelImageSupport, ...deployment.imageSupport },
      modelFacts: await facts(lane, deployment.data),
    }
  }
}
