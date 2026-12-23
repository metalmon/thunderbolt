/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { invoke } from '@tauri-apps/api/core'
import { z } from 'zod'

import {
  foundDocumentDelivery,
  labelReadAnswer,
  labelSearchAnswer,
  type SourceRegistry,
} from '@/fork/citations/file-search-sources'
import type { ToolConfig } from '@/types'
import type { DeliveredSource } from './source-delivery'
import { deliverSource, handOverPages, type PageImage } from './source-delivery'

/**
 * The agent's file-search tools: glossa's reader profile, with the graph off.
 *
 * The descriptions are RUSSIAN, including the text the model reads. That is a
 * deliberate exception to the fork's "model-facing text stays English" rule and
 * it stops at this toolset: the corpus inside the perimeter is worked by a 4B
 * model, which drifts into English replies noticeably more often when its tool
 * descriptions are English. The wording is lifted from the `notes` agent's
 * `SKILL.toml`, where it is already proven on that model. The system prompt, the
 * citation contract and every other model-facing text stay English.
 *
 * The limits (50 hits, 6 grep matches, no raw read) are not in these schemas:
 * they are fixed on the native side, so the model has no field to raise.
 */
const call = async (kind: string, argument: string): Promise<string> => {
  try {
    return await invoke<string>('file_search_query', { kind, argument })
  } catch (error) {
    // A tool answers the model in text. A throw here would abort the turn over
    // a folder that was switched off mid-send, which the model can recover from
    // on its own if it is simply told.
    return error instanceof Error ? error.message : String(error)
  }
}

/**
 * @param context - What the send knows and a tool cannot: whether the model
 *   reads images, and the channel a page rides to the following turn.
 * @param registry - The turn's source registry, shared with the web tools. Documents
 *   are registered into it from inside `execute`, because that is the first moment an
 *   answer exists to register. Absent on a path that collects no sources, and then the
 *   answers simply carry no citation numbers.
 */
export const createFileSearchTools = (
  context?: () => { modelSeesImages?: string; pages?: unknown },
  registry?: SourceRegistry,
): ToolConfig[] => [
  {
    name: 'files_search',
    description: 'Смысловой поиск по файлам в папках, открытых для поиска. Возвращает куски с рефами вида путь#номер.',
    verb: 'Searching files',
    parameters: z.object({ query: z.string().describe('вопрос или набор слов целиком') }),
    cacheable: true,
    execute: async ({ query }: { query: string }) => {
      const out = await call('search', query)
      return registry ? labelSearchAnswer(out, registry) : out
    },
  },
  {
    name: 'files_read',
    description:
      'Прочитать кусок по рефу путь#номер. Читать имеет смысл то, на что опираешься в ответе. Ответ `no extractable text` означает скан без текстового слоя: текста оттуда не будет, и картинки тебе не придут.',
    verb: 'Reading document',
    parameters: z.object({
      path: z.string().describe('реф куска ровно в том виде, как его напечатал поиск'),
      page_image: z
        .boolean()
        .optional()
        .describe('только для страницы PDF, таблица которой плохо читается текстом: вернуть страницу картинкой'),
    }),
    cacheable: true,
    execute: async (
      { path, page_image: pageImage }: { path: string; page_image?: boolean },
      options?: { toolCallId?: string },
    ) => {
      // ⚠ The picture is the MODEL's call, the way glossa describes `read` to the
      // agent: "if a PDF table page is hard to read as text, call read again with
      // page_image: true". It is not a property of the model that is answering.
      // Asking for it whenever the model could read pictures made every non-PDF
      // read fail — glossa renders a page for PDFs only — and the chunk's text was
      // lost with it, so the agent went looking for a way around its own tool.
      const intake = context?.()
      const seesImages = intake?.modelSeesImages === 'supported'
      const out = await invoke<{ text: string; images: PageImage[] }>('file_search_read', {
        reference: path,
        // A model that cannot see pictures gains nothing from the bytes.
        pageImage: pageImage === true && seesImages,
        // Форк: ответ для МОДЕЛИ — с заголовком куска, подвалом и оговоркой. Текст
        // без обвязки просит панель (`loadFoundDocumentText`), и просит его тем же
        // вызовом с признаком. Признак обязателен нарочно: забытый обязан падать.
        forPreview: false,
      })
      const text = registry ? labelReadAnswer(out.text, path, registry) : out.text
      if (!seesImages || out.images.length === 0) {
        return text
      }
      return handOverPages(text, out.images, options?.toolCallId ?? `files_read:${path}`, intake?.pages)
    },
  },
  {
    name: 'files_grep',
    description:
      'Точный поиск по строке или регулярному выражению: обозначение, номер, наименование из таблицы. Выдача — целые строки файла, поэтому не ищи по общему слову.',
    verb: 'Searching text',
    parameters: z.object({ pattern: z.string().describe('строка или регулярное выражение') }),
    cacheable: true,
    execute: async ({ pattern }: { pattern: string }) => call('grep', pattern),
  },
  {
    name: 'files_glob',
    description: 'Найти документы по имени файла или маске пути.',
    verb: 'Listing documents',
    parameters: z.object({ pattern: z.string().describe('маска, например **/*.docx или Документы/2026*') }),
    cacheable: true,
    execute: async ({ pattern }: { pattern: string }) => call('glob', pattern),
  },
  {
    name: 'files_find',
    description:
      'Найти документы по имени, расширению или времени правки — не читая содержимое. Гибче files_glob: когда известно, как документ примерно называется, но не точный путь. Все аргументы необязательны.',
    verb: 'Finding documents',
    parameters: z.object({
      pattern: z.string().optional().describe('часть имени, регулярное выражение'),
      extensions: z.array(z.string()).optional().describe('расширения без точки, например ["docx","pdf"]'),
      changedWithin: z.string().optional().describe('правлен не позже чем, например 7d или 2w'),
    }),
    cacheable: true,
    execute: async ({
      pattern,
      extensions,
      changedWithin,
    }: {
      pattern?: string
      extensions?: string[]
      changedWithin?: string
    }) => {
      try {
        return await invoke<string>('file_search_find', { pattern, extensions, changedWithin })
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
    },
  },
  {
    name: 'files_index',
    // ⚠⚠ Назначение названо прямо: для ПОИСКА, не для чтения. Если этого не
    // сказать, слабая модель начнёт звать его перед каждым `files_read`.
    description:
      'Пересмотреть файлы и обновить индекс, чтобы поиск находил свежие правки. Звать, когда из разговора известно, что документ меняли. С путём одного документа ответ приходит по факту: переиндексирован или почему нет. Без пути — сверка всех папок, она идёт долго, и ответ означает «запущена»: повтори поиск через несколько секунд.',
    verb: 'Indexing files',
    parameters: z.object({
      path: z.string().optional().describe('реф или путь одного документа; без него — все папки'),
    }),
    // Не кэшируется: это действие, а не выдача.
    execute: async ({ path }: { path?: string }) => {
      try {
        return await invoke<string>('file_search_index', { path })
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
    },
  },
  {
    name: 'files_source',
    description:
      'Отдать человеку оригинал документа целиком. Это доставка файла, а не чтение: применять, когда просят именно файл или когда человеку нужен первоисточник. Файл уйдёт человеку вложением, тебе придёт только строка о том, что отдано.',
    verb: 'Delivering document',
    parameters: z.object({ path: z.string().describe('реф документа или его путь') }),
    // The model reads the note; the `deliveredFiles` beside it are the chip's,
    // and handing them over as JSON would be noise it cannot act on.
    toModelOutput: ({ output }: { output: unknown }) => ({
      type: 'text' as const,
      value: typeof output === 'object' && output !== null && 'text' in output ? String(output.text) : String(output),
    }),
    // Not cacheable: it writes a file into the user's store on every call.
    execute: async ({ path }: { path: string }) => {
      // ⚠⚠ The call id is DERIVED from the document, not the live `toolCallId`. The
      // store key is a hash of `mcp://<callId>/<index>/<name>`, so a uuid made it new
      // every time: a citation could not name the blob before it existed, and a second
      // delivery of the same document wrote a second copy of the same bytes. One
      // derivation serves both sides — see `foundDocumentDelivery`.
      const delivery = foundDocumentDelivery(path)
      let delivered: DeliveredSource
      try {
        // ⚠⚠ `withBytes: false` — байты на доставке не нужны НИКОМУ: модель их не
        // видит, а чипу довольно имени, типа и размера. Подлинник у найденного
        // документа один — файл на диске; просмотр и «Скачать» сходят за ним сами,
        // когда человек нажмёт. Раньше base64 ехал через IPC на каждую доставку и
        // ложился копией в базу вложений — рядом с файлом, который уже лежит рядом.
        delivered = await invoke<DeliveredSource>('file_search_source', { reference: path, withBytes: false })
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
      // The document goes to the person; the model gets the note and never the
      // bytes — a base64 document in the context window is the whole budget.
      return deliverSource(delivered, delivery)
    },
  },
]

/** The names this toolset adds, for the places that gate on them. */
export const fileSearchToolNames: readonly string[] = [
  'files_search',
  'files_read',
  'files_grep',
  'files_glob',
  'files_find',
  'files_index',
  'files_source',
]
