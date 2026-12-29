/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import * as core from '@tauri-apps/api/core'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test'
import type { FolderView } from '../folders-store'
import { useFileSearchFoldersStore } from '../folders-store'
import FileSearchSettingsPage from './index'

const folder = (over: Partial<FolderView> = {}): FolderView => ({
  label: 'Документы',
  name: 'Документы',
  path: 'D:\\Работа\\Документы',
  enabled: true,
  documents: 128,
  stillIndexed: null,
  updatedAt: null,
  unreadable: [],
  unreachable: null,
  ...over,
})

const show = (
  folders: FolderView[],
  running = false,
  available = true,
  progress: { done: number; total: number | null } | null = null,
  blockedBy: string[] = [],
) => {
  useFileSearchFoldersStore.setState({ folders, status: { running, progress, blockedBy }, available, loaded: true })
  return render(<FileSearchSettingsPage />)
}

beforeEach(() => {
  // The page reads on mount; the store is seeded per test instead.
  spyOn(core, 'invoke').mockRejectedValue(new Error('not in a test'))
})

afterEach(() => {
  cleanup()
  mock.restore()
  useFileSearchFoldersStore.setState({
    folders: [],
    status: { running: false, progress: null, blockedBy: [] },
    available: true,
  })
})

describe('the file-search settings page', () => {
  /* ⚠⚠ Здесь и ниже проверяется АНГЛИЙСКИЙ исходник, а не русский перевод: в тестах
     макросы локализации подменены тождеством и отдают msgid. Первая редакция этих
     четырёх искала русский — и две «зелёные» были зелены по построению, потому что
     искали строку, которой в этой среде не бывает вовсе. */
  it('⚠⚠ до ответа рабочего страница МОЛЧИТ, а не говорит «папок пока нет»', () => {
    // Список приходит межпроцессным вызовом, а отрисовка идёт сразу. До 29.12 человек
    // с папками видел при каждом первом заходе вспышку «Папок пока нет» — нашёл заказчик.
    // Ноль папок и «ещё не спрашивали» — разные вещи.
    useFileSearchFoldersStore.setState({
      folders: [],
      status: { running: false, progress: null, blockedBy: [] },
      available: true,
      loaded: false,
    })
    render(<FileSearchSettingsPage />)

    expect(screen.queryByText('No folders yet')).toBeNull()
    expect(screen.queryByText('File search is only available in the desktop app')).toBeNull()
  })

  it('после ответа пустота называется пустотой', () => {
    useFileSearchFoldersStore.setState({
      folders: [],
      status: { running: false, progress: null, blockedBy: [] },
      available: true,
      loaded: true,
    })
    render(<FileSearchSettingsPage />)

    expect(screen.getByText('No folders yet')).toBeTruthy()
  })

  it('⚠⚠ папка, которая не открылась, названа В СПИСКЕ, а не только в карточке', () => {
    // Строку сканируют глазами; до 29.12 лежащая папка была в списке неотличима от
    // живой, и причину приходилось искать, открыв карточку. Рейка рваная — четвёртая
    // фактура системы, «не вышло»; значения у неё нет, мерить нечего.
    show([folder({ unreachable: 'Отказано в доступе' })])

    expect(screen.getByText('No access')).toBeTruthy()
  })

  it('открывшаяся папка про доступ молчит', () => {
    show([folder({ unreachable: null })])

    expect(screen.queryByText('No access')).toBeNull()
  })

  it('⚠⚠ несостоявшаяся пересборка названа ОТДЕЛЬНО от папки, и сказано чем грозит', () => {
    // Это другая беда, чем «папка не открылась»: строка говорит про ОДНУ папку,
    // а отказ пересборки оставляет на старой схеме ВЕСЬ индекс — ответы по исправным
    // папкам тоже ненадёжны. Без этого человек прочитал бы «одна выпала».
    show([folder({ unreachable: 'Отказано в доступе' })], false, true, null, ['Шара'])

    expect(screen.getByText('Search answers may be inaccurate')).toBeTruthy()
    expect(screen.getByText(/Шара/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open the log' })).toBeTruthy()
  })

  it('без отказа пересборки карточки нет вовсе', () => {
    // Случай редкий — только при отставшей схеме. В обычный день этого блока быть не
    // должно, даже когда папка не открывается.
    show([folder({ unreachable: 'Отказано в доступе' })])

    expect(screen.queryByText('Search answers may be inaccurate')).toBeNull()
  })

  it('⚠ отказ формы показан ОДИН раз, а не и в форме, и на странице', async () => {
    // Одно значение на двоих рисовало отказ дважды — снимок заказчика 23.12.2026.
    const refusal = 'Папка не добавлена'
    // ⚠ Приведение к `typeof core.invoke`, а не `as never` на возврате: у `invoke` обобщённая
    // сигнатура `<T>(cmd, args?) => Promise<T>`, под которую конкретный союз не подходит.
    spyOn(core, 'invoke').mockImplementation((async (command: string) => {
      if (command === 'file_search_add') {
        throw new Error(refusal)
      }
      if (command === 'file_search_folders') {
        return []
      }
      return { running: false, progress: null, blockedBy: [] }
    }) as typeof core.invoke)
    show([])

    fireEvent.click(screen.getByLabelText('Add folder'))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'glossa' } })
    fireEvent.change(screen.getByLabelText('Path'), { target: { value: 'E:\glossa' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await screen.findAllByText(refusal)

    expect(screen.getAllByText(refusal)).toHaveLength(1)
  })

  it('показывает путь подписью строки, а не число документов', () => {
    show([folder()])

    expect(screen.getByText('D:\\Работа\\Документы')).toBeTruthy()
  })

  it('пока первый проход не кончился, числа документов нет вовсе, а не ноль', () => {
    show([folder({ documents: null })], true)

    expect(screen.queryByText('0')).toBeNull()
  })

  /*
   * ⚠ Выключенная папка не ищется, поэтому числа документов у неё нет. Карточка
   * трактовала «числа нет» как «считаю…», и человек видел вечный подсчёт там,
   * где считать нечего.
   *
   * ⚠⚠ Прежняя редакция этого комментария объясняла отсутствие числа тем, что
   * «выключение убирает документы из индекса». Это ИЗМЕРЕНО НЕВЕРНЫМ: выдачу
   * глушит отбор по метке, а документы остаются до ближайшей сверки — ровно
   * поэтому ниже и появилась вторая строка.
   */
  it('у выключенной папки не считает, а говорит, что она не ищется', () => {
    show([folder({ enabled: false, documents: null, stillIndexed: null })], true)
    fireEvent.click(screen.getByText('Документы'))

    // В тестах макросы отдают ИСХОДНУЮ строку, не перевод.
    expect(screen.queryByText('counting…')).toBeNull()
    expect(screen.getByText('Not searched')).toBeTruthy()
  })

  /*
   * ⚠ «Не ищется» в одиночку читается как «её документов тут больше нет», а это
   * неправда до ближайшей сверки: выдача замолкает сразу, а извлечённый текст
   * лежит рядом с установкой. Для закрытого контура разница и есть вопрос.
   */
  it('у выключенной папки говорит, сколько её документов ещё в индексе', () => {
    show([folder({ enabled: false, documents: null, stillIndexed: 1619 })], true)
    fireEvent.click(screen.getByText('Документы'))

    expect(screen.getByText('Not searched')).toBeTruthy()
    expect(screen.getByText(/documents still in the index/)).toBeTruthy()
    expect(document.body.textContent).toContain('1619')
  })

  /*
   * ⚠⚠ Сетевая шара, к которой нет доступа, отдаёт обходу ноль файлов и НИ ОДНОЙ
   * ошибки — так решила glossa, чтобы одна отвалившаяся шара не стоила индексу
   * остальных. Поэтому карточка такой папки показывала «0 документов», то есть
   * была неотличима от пустой, и человеку не говорилось ничего.
   */
  it('у недоступной папки называет причину ВМЕСТО числа документов', () => {
    show([folder({ documents: 0, unreachable: 'Отказано в доступе' })])
    fireEvent.click(screen.getByText('Документы'))

    expect(screen.getByText('Folder is unavailable')).toBeTruthy()
    expect(screen.getByText('Отказано в доступе')).toBeTruthy()
    // Ноль не должен стоять рядом: он отвечает на вопрос «сколько документов», а
    // правильный ответ здесь — что на вопрос ответить нечем.
    expect(screen.queryByText('0')).toBeNull()
  })

  it('у доступной папки о доступности не говорит ничего', () => {
    show([folder({ documents: 128 })])
    fireEvent.click(screen.getByText('Документы'))

    expect(screen.queryByText('Folder is unavailable')).toBeNull()
    expect(document.body.textContent).toContain('128')
  })

  it('показывает один ход индексации на весь список, а не по строке на папку', () => {
    show([folder({ label: 'Документы' }), folder({ label: 'Чертежи', path: 'E:\\Чертежи' })], true)

    // ⚠ Роль сменилась со `status` на `progressbar`, и это вернее: идущая
    // работа — это ход, а не сообщение. Неопределённый ход — тот же
    // `progressbar`, но без `aria-valuenow`, как и предписывает ARIA.
    expect(screen.getAllByRole('progressbar')).toHaveLength(1)
  })

  it('когда проход не идёт, строки о нём нет', () => {
    show([folder()])

    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  /*
   * ⚠⚠ Тиков может не быть вовсе, хотя работа идёт: обход каталогов не
   * докладывает ничего, пока не возьмёт замок, а на сетевой шаре это минуты.
   * В этом случае рейка ОБЯЗАНА быть — пунктиром, а не пустотой.
   */
  it('работа без хода всё равно показана', () => {
    show([folder()], true, true, null)

    const rail = screen.getByRole('progressbar')
    expect(rail.hasAttribute('aria-valuenow')).toBe(false)
  })

  it('когда доля есть, она и показана', () => {
    show([folder()], true, true, { done: 42, total: 100 })

    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('42')
  })

  it('без папок объясняет, что делать, а не показывает пустоту', () => {
    show([])

    expect(screen.getByRole('button', { name: /choose a folder/i })).toBeTruthy()
  })

  it('«плюс» открывает панель с двумя полями, а не системный диалог', () => {
    show([folder()])

    fireEvent.click(screen.getByRole('button', { name: /add folder/i }))

    expect(screen.getByLabelText(/name/i)).toBeTruthy()
    expect(screen.getByLabelText(/path/i)).toBeTruthy()
  })

  it('на платформе без этих команд говорит об этом, а не предлагает добавить папку', () => {
    show([], false, false)

    expect(screen.queryByRole('button', { name: /choose a folder/i })).toBeNull()
    expect(screen.getByText(/only available in the desktop app/i)).toBeTruthy()
  })
})
