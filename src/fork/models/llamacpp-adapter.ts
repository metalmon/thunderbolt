/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { ImageSupport } from '@shared/defaults/models'

/* Fork-owned (metalmon / Volt). Do not upstream. */

import {
  asRecord,
  emptyDiscovery,
  isErrorBody,
  positiveInt,
  reasoningAbsent,
  reasoningUnknown,
  serverRoot,
  type Discovery,
  type DiscoveredModel,
  type JsonGet,
  type ReasoningAnswer,
} from './discovery'

/**
 * `autoload=false` matters: on a router-mode server a bare `/props` loads a model just to
 * answer, which on a 4B at 262144 tokens is a visible stall and a GPU allocation the user
 * did not ask for.
 */
const propsPath = '/props?autoload=false'
const modelsPath = '/v1/models'

/**
 * `/props` for ONE id.
 *
 * A router-mode `llama-server` serves many models behind one address, and `/props`
 * describes whichever one the request routes to — upstream routes it by the `model`
 * query parameter. Asking once and spreading that answer over every id the list returns
 * is what made a sighted model's verdict land on a blind one, and the window, the
 * reasoning levels and tool support rode along with it.
 *
 * A single-model server has nothing to route and ignores the parameter, so it is asked
 * the bare path it has always answered.
 */
const propsFor = (id: string | undefined): string =>
  id === undefined ? propsPath : `/props?model=${encodeURIComponent(id)}&autoload=false`

/**
 * Reasoning, read from `chat_template_caps`, which comes in two measured shapes.
 *
 * Upstream `b12849` carries the booleans *and* the arrays together
 * (`supports_reasoning_effort: false` beside `reasoning_effort_levels: []`); LM Studio's
 * bundled backend `b1-36e36e6` carries the booleans only. The difference is the build,
 * not an LM Studio patch.
 *
 * The rule, in order:
 * - a non-empty `reasoning_effort_levels` names the levels;
 * - an empty array, or `supports_reasoning_effort: false`, is a consistent "honours none";
 * - a `true` boolean with no levels named is **unknown** — the template honours effort but
 *   the build did not enumerate it, and inventing a ladder here is exactly what upstream's
 *   own rule forbids ("never the provider's lossy low/medium/high preset map");
 * - neither field present means an older build, so unknown. Never "no reasoning".
 *
 * Parsing `chat_template` for a build carrying neither is a deliberate non-goal here.
 */
const readReasoning = (props: Record<string, unknown> | undefined): ReasoningAnswer => {
  const caps = asRecord(props?.chat_template_caps)
  if (!caps) {
    return reasoningUnknown
  }
  const reported = caps.reasoning_effort_levels
  if (Array.isArray(reported)) {
    const levels = reported.filter((level): level is string => typeof level === 'string')
    if (levels.length > 0) {
      return { kind: 'levels', levels }
    }
    return reasoningAbsent
  }
  return caps.supports_reasoning_effort === false ? reasoningAbsent : reasoningUnknown
}

/**
 * The live window. `default_generation_settings.n_ctx` is the only number there — this
 * server reports no model maximum, because the window is what it was started with.
 */
/**
 * Whether the model these properties describe reads images.
 *
 * `modalities: { vision, video, audio }` — a boolean, so the answer is definite for THAT
 * model. A build that reports no `modalities` leaves it unknown rather than guessing from
 * the model's name.
 */
const readImages = (props: Record<string, unknown> | undefined): ImageSupport | 'unknown' => {
  const vision = asRecord(props?.modalities)?.vision
  return typeof vision === 'boolean' ? (vision ? 'supported' : 'unsupported') : 'unknown'
}

const readWindow = (props: Record<string, unknown> | undefined): number | undefined =>
  positiveInt(asRecord(props?.default_generation_settings)?.n_ctx)

/**
 * The ids this server answers to.
 *
 * Upstream `b12849` returns both shapes at once — `{models, object, data}` — while LM
 * Studio's backend returns Ollama's shape only. So `data[].id` first, then
 * `models[].model`. Verbatim: without `--alias` the id is the model's Windows path, and a
 * request carrying a prettified version of it is a request for a model that does not
 * exist.
 */
const readIds = (body: unknown): string[] => {
  const listed = asRecord(body)
  const openAiShaped = Array.isArray(listed?.data)
    ? listed.data.map((entry) => asRecord(entry)?.id).filter((id): id is string => typeof id === 'string' && id !== '')
    : []
  if (openAiShaped.length > 0) {
    return openAiShaped
  }
  return Array.isArray(listed?.models)
    ? listed.models
        .map((entry) => asRecord(entry)?.model)
        .filter((id): id is string => typeof id === 'string' && id !== '')
    : []
}

/** `/props` is advisory: a build that will not answer it still serves its models. */
const optional = async (fetchJson: JsonGet, url: string): Promise<unknown> => {
  try {
    const body = await fetchJson(url)
    return isErrorBody(body) ? undefined : body
  } catch {
    return undefined
  }
}

/** The model list is not advisory: an unreachable server must not read as an empty one. */
const required = async (fetchJson: JsonGet, url: string): Promise<unknown> => {
  const body = await fetchJson(url)
  return isErrorBody(body) ? undefined : body
}

/** Everything one `/props` body says about the one model it describes. */
type ServerAnswers = {
  window: number | 'unknown'
  reasoning: ReasoningAnswer
  tools: boolean | 'unknown'
  images: ImageSupport | 'unknown'
}

const unknownAnswers: ServerAnswers = {
  window: 'unknown',
  reasoning: reasoningUnknown,
  tools: 'unknown',
  images: 'unknown',
}

const answersFrom = (props: unknown): ServerAnswers => {
  const record = asRecord(props)
  if (!record) {
    return unknownAnswers
  }
  const tools = asRecord(record.chat_template_caps)?.supports_tools
  return {
    window: readWindow(record) ?? 'unknown',
    reasoning: readReasoning(record),
    tools: typeof tools === 'boolean' ? tools : 'unknown',
    images: readImages(record),
  }
}

/**
 * The list first, then `/props` for each id it returns.
 *
 * `/props` stays advisory: a list that answers while `/props` does not still yields
 * models, with an unknown window rather than a zero. In router mode that is the normal
 * answer for a model nobody has loaded yet — `autoload=false` declines to load one just
 * to be asked, and "unknown" is the honest reading of silence.
 */
export const discoverLlamaCpp = async (baseUrl: string, fetchJson: JsonGet): Promise<Discovery> => {
  const root = serverRoot(baseUrl)
  const ids = readIds(await required(fetchJson, `${root}${modelsPath}`))
  if (ids.length === 0) {
    return emptyDiscovery
  }

  // One id is one model, routed or not, so it keeps the bare path.
  const probes = ids.length === 1 ? [undefined] : ids
  const bodies = await Promise.all(probes.map((id) => optional(fetchJson, `${root}${propsFor(id)}`)))
  const answers = new Map(ids.map((id, index) => [id, answersFrom(bodies[index])]))
  const answerFor = (id: string): ServerAnswers => answers.get(id) ?? unknownAnswers

  return {
    models: ids.map((id) => ({ id, kind: 'chat' }) satisfies DiscoveredModel),
    contextWindow: (id) => answerFor(id).window,
    reasoning: (id) => answerFor(id).reasoning,
    tools: (id) => answerFor(id).tools,
    images: (id) => answerFor(id).images,
  }
}
