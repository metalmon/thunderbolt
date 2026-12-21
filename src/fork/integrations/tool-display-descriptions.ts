/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { msg } from '@lingui/core/macro'
import type { I18n } from '@lingui/core'

/**
 * Fork: display-only, localizable descriptions for the built-in managed tools.
 *
 * The tool `description` shipped in `src/integrations/**` is model-facing — it
 * carries the behaviour-critical citation contract (`[Source N]`, `Cite with
 * [N]`, exact tool names) and MUST stay English so the model keeps citing
 * correctly. But that same string is also rendered verbatim in the "Available
 * tools" UI, where an English blob is wrong for a RU-first build.
 *
 * This map provides a clean, user-facing description keyed on the tool `name`.
 * The integrations UI mapper prefers it; the model path (getAvailableTools →
 * createToolset, which reads the tool `configs` directly) is never touched.
 * Descriptors are declared at module scope and resolved at the render site with
 * `i18n._(...)`, per the project's module-scope-freezes-the-locale rule.
 *
 * Returns `undefined` for any tool without a display override, so the UI falls
 * back to the raw model-facing description.
 */
const displayDescriptions: Record<string, ReturnType<typeof msg>> = {
  search: msg`Searches the web and returns results with their sources.`,
  fetch_content: msg`Opens a public web page and extracts its readable text, with the source.`,
}

/** Resolve a localized display description for a built-in tool, or `undefined`. */
export const forkToolDisplayDescription = (name: string, i18n: I18n): string | undefined => {
  const descriptor = displayDescriptions[name]
  return descriptor ? i18n._(descriptor) : undefined
}

/**
 * Fork: display-only, localizable NAMES for the built-in tools.
 *
 * They are read in the step list, where they name what the agent is DOING, so
 * the Russian reads first person — "Ищу в файлах", not "Поиск по файлам". Two
 * of them carry their own source string for that reason: `File search` and
 * `Web search` are also the names of settings sections, which must stay nouns,
 * and one msgid cannot be both.
 *
 * Same split as the descriptions above, one level up: the tool is called
 * `fetch_content` on the wire and must stay so — the model's contract names it —
 * but the step list showed the raw name title-cased ("Fetch Content") in the
 * middle of a Russian conversation, because `formatDisplayName`
 * (`src/lib/tool-metadata.ts`) only knows how to capitalise.
 *
 * Only the built-in names live here. Tools discovered at runtime — MCP servers,
 * Mini Apps — keep falling through to the English formatter: their names come
 * from someone else's catalogue and we have nothing to translate them from.
 */
const displayNames: Record<string, ReturnType<typeof msg>> = {
  search: msg`Search the web`,
  fetch_content: msg`Read page`,
  render_html: msg`Render page`,
  skill: msg`Skill`,
  get_app_context: msg`Read app`,
  // The file-search toolset (fork/file-search). Named per tool rather than
  // title-cased, for the reason above: "Files Search" in the middle of a
  // Russian conversation is the raw wire name showing through.
  files_search: msg`Search in files`,
  files_read: msg`Read document`,
  files_grep: msg`Search text`,
  files_glob: msg`Find documents`,
  files_find: msg`Find by name`,
  files_index: msg`Refresh the index`,
  files_source: msg`Fetch document`,
  // Built-ins that were falling through to the English title-caser: the step
  // list showed "Read Memory" and "Save Memory" in a Russian conversation.
  read_memory: msg`Read memory`,
  save_memory: msg`Save memory`,
  run_office_script: msg`Office file`,
  get_current_weather: msg`Weather`,
  get_weather_forecast: msg`Forecast`,
  // Integration tools, shown only when that integration is connected.
  google_check_inbox: msg`Check inbox`,
  google_search_emails: msg`Search email`,
  google_get_email: msg`Open email`,
  google_draft_email: msg`Draft email`,
  google_check_calendar: msg`Check calendar`,
  microsoft_list_messages: msg`List messages`,
  microsoft_search_onedrive: msg`Search OneDrive`,
  microsoft_get_message: msg`Open message`,
  microsoft_get_onedrive_file_content: msg`Read OneDrive file`,
}

/** Resolve a localized display name for a built-in tool, or `undefined`. */
export const forkToolDisplayName = (name: string, i18n: I18n): string | undefined => {
  const descriptor = displayNames[name]
  return descriptor ? i18n._(descriptor) : undefined
}
