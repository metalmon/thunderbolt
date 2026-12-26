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

const show = (folders: FolderView[], running = false, available = true) => {
  useFileSearchFoldersStore.setState({ folders, status: { running }, available })
  return render(<FileSearchSettingsPage />)
}

beforeEach(() => {
  // The page reads on mount; the store is seeded per test instead.
  spyOn(core, 'invoke').mockRejectedValue(new Error('not in a test'))
})

afterEach(() => {
  cleanup()
  mock.restore()
  useFileSearchFoldersStore.setState({ folders: [], status: { running: false }, available: true })
})

describe('the file-search settings page', () => {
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
      return { running: false }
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

    expect(screen.getAllByRole('status')).toHaveLength(1)
  })

  it('когда проход не идёт, строки о нём нет', () => {
    show([folder()])

    expect(screen.queryByRole('status')).toBeNull()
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
