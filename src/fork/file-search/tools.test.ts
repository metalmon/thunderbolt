/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import * as core from '@tauri-apps/api/core'
import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test'
import { createFileSearchTools } from './tools'

afterEach(() => mock.restore())

const byName = (name: string) => {
  const tool = createFileSearchTools().find((config) => config.name === name)
  if (!tool) {
    throw new Error(`нет инструмента ${name}`)
  }
  return tool
}

describe('createFileSearchTools', () => {
  it('объявляет ровно семь инструментов и ни одного графового', () => {
    expect(createFileSearchTools().map((tool) => tool.name)).toEqual([
      'files_search',
      'files_read',
      'files_grep',
      'files_glob',
      'files_find',
      'files_index',
      'files_source',
    ])
  })

  it('files_index без пути сверяет всё, с путём — один документ', async () => {
    const invoke = spyOn(core, 'invoke').mockResolvedValue('Сверка запущена.')

    await byName('files_index').execute({})
    expect(invoke).toHaveBeenCalledWith('file_search_index', { path: undefined })

    await byName('files_index').execute({ path: 'Записки/договор.docx' })
    expect(invoke).toHaveBeenCalledWith('file_search_index', { path: 'Записки/договор.docx' })
  })

  it('files_index отвечает модели текстом, а не бросает', async () => {
    // ⚠ Бросок оборвал бы ход из-за того, что папки выключили между делом.
    spyOn(core, 'invoke').mockRejectedValue(new Error('папки для поиска не добавлены'))

    const answer = await byName('files_index').execute({})

    expect(answer).toBe('папки для поиска не добавлены')
  })

  it('files_find ищет по имени, расширению и свежести, не читая содержимое', async () => {
    const invoke = spyOn(core, 'invoke').mockResolvedValue('К/ведомость.txt')

    await byName('files_find').execute({ pattern: 'ведомость', extensions: ['txt'], changedWithin: '7d' })

    expect(invoke).toHaveBeenCalledWith('file_search_find', {
      pattern: 'ведомость',
      extensions: ['txt'],
      changedWithin: '7d',
    })
  })

  it('files_find не требует ни одного аргумента', () => {
    const shape = byName('files_find').parameters.shape
    expect(Object.keys(shape).sort()).toEqual(['changedWithin', 'extensions', 'pattern'])
  })

  it('описания читает модель, поэтому они по-русски', () => {
    for (const tool of createFileSearchTools()) {
      expect(tool.description).toMatch(/[а-яё]/i)
    }
  })

  it('не даёт модели поля, которым она подняла бы предел выдачи', () => {
    const fields = Object.keys(byName('files_search').parameters.shape)

    expect(fields).toEqual(['query'])
  })

  it('не даёт модели поля, которым она подняла бы число совпадений grep', () => {
    expect(Object.keys(byName('files_grep').parameters.shape)).toEqual(['pattern'])
  })

  /*
   * Пределы (50 находок, 6 совпадений grep) зажаты нативно, поля для них у модели
   * нет. А `page_image` — наоборот, её собственный выбор: так этот параметр и
   * описан у glossa, «если страница таблицы PDF плохо читается текстом, вызови
   * read ещё раз с page_image: true».
   */
  it('даёт модели ровно реф и выбор картинки, и ни одного предела', () => {
    expect(Object.keys(byName('files_read').parameters.shape)).toEqual(['path', 'page_image'])
  })

  it('зовёт одну нативную команду, называя инструмент', async () => {
    const invoke = spyOn(core, 'invoke').mockResolvedValue('нашлось')

    const answer = await byName('files_search').execute({ query: 'перпендикулярность' })

    expect(invoke).toHaveBeenCalledWith('file_search_query', {
      kind: 'search',
      argument: 'перпендикулярность',
    })
    expect(answer).toBe('нашлось')
  })

  it('читает кусок по рефу путь#номер как есть, не разбирая его', async () => {
    const invoke = spyOn(core, 'invoke').mockResolvedValue({ text: 'текст куска', images: [] })

    await byName('files_read').execute({ path: 'Документы/записка.docx#3' })

    expect(invoke).toHaveBeenCalledWith('file_search_read', {
      reference: 'Документы/записка.docx#3',
      pageImage: false,
      // ⚠⚠ Путь МОДЕЛИ просит ответ для модели. Тем же вызовом с `forPreview: true`
      // панель просит текст документа без обвязки — и перепутать их нельзя ни в ту,
      // ни в другую сторону. См. `src/fork/documents/found-document-paths.ts`.
      forPreview: false,
    })
  })

  /*
   * ⚠⚠ Дефект, который это закрывает. Картинку страницы просили ВСЕГДА, едва
   * модель умела их читать, — а glossa рисует страницу только для PDF. Чтение
   * .docx падало с «page_image is only supported for PDF», текст куска терялся
   * целиком, и агент шёл искать обход собственного инструмента чтения.
   */
  it('не просит картинку страницы, пока модель сама её не попросила', async () => {
    const invoke = spyOn(core, 'invoke').mockResolvedValue({ text: 'текст куска', images: [] })
    const tools = createFileSearchTools(() => ({ modelSeesImages: 'supported' }))
    const read = tools.find((tool) => tool.name === 'files_read')!

    await read.execute({ path: 'Записки/записка.docx#1' })

    expect(invoke).toHaveBeenCalledWith('file_search_read', {
      reference: 'Записки/записка.docx#1',
      pageImage: false,
      forPreview: false,
    })
  })

  it('просит картинку страницы, когда модель попросила и умеет их читать', async () => {
    const invoke = spyOn(core, 'invoke').mockResolvedValue({ text: 'текст куска', images: [] })
    const tools = createFileSearchTools(() => ({ modelSeesImages: 'supported' }))
    const read = tools.find((tool) => tool.name === 'files_read')!

    await read.execute({ path: 'Записки/смета.pdf#4', page_image: true })

    expect(invoke).toHaveBeenCalledWith('file_search_read', {
      reference: 'Записки/смета.pdf#4',
      pageImage: true,
      forPreview: false,
    })
  })

  it('модели, которая картинок не видит, их не просит даже по её просьбе', async () => {
    const invoke = spyOn(core, 'invoke').mockResolvedValue({ text: 'текст куска', images: [] })

    await byName('files_read').execute({ path: 'Записки/смета.pdf#4', page_image: true })

    expect(invoke).toHaveBeenCalledWith('file_search_read', {
      reference: 'Записки/смета.pdf#4',
      pageImage: false,
      forPreview: false,
    })
  })

  it('files_source отдаёт файл вложением, а модели — только строку о выдаче', async () => {
    const delivered = {
      note: 'отдан целиком: записка.docx',
      name: 'записка.docx',
      mime: 'application/msword',
      base64: 'UEsDBA==',
    }
    spyOn(core, 'invoke').mockResolvedValue(delivered)

    const tool = byName('files_source')
    const answer = (await tool.execute({ path: 'Документы/записка.docx' })) as {
      text: string
      deliveredFiles: unknown[]
    }

    // Чип рисуется по `deliveredFiles` у вывода инструмента; голая строка его не даёт.
    expect(Array.isArray(answer.deliveredFiles)).toBe(true)
    expect(JSON.stringify(answer)).not.toContain(delivered.base64)
    // Модель читает проекцию — строку, а не ссылки на вложения.
    expect(tool.toModelOutput?.({ output: answer })).toEqual({ type: 'text', value: answer.text })
  })

  it('файл не кешируется: каждый вызов пишет вложение заново', () => {
    expect(byName('files_source').cacheable).toBeFalsy()
    expect(byName('files_search').cacheable).toBe(true)
  })

  it('отказ нативной стороны доходит до модели текстом, а не падением хода', async () => {
    spyOn(core, 'invoke').mockRejectedValue(new Error('no folder labelled docs'))

    const answer = await byName('files_grep').execute({ pattern: 'ГОСТ 2.307' })

    expect(answer).toContain('no folder labelled docs')
  })
})
