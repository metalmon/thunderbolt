/* Copyright (c) 2026 Okta Plus. All rights reserved.
 * Fork-owned module. Not part of the upstream MPL-2.0 work. */

import { describe, expect, it } from 'bun:test'

import { bytesMatchTheName, looksLike, sniff } from './bytes-match-the-name'

const blobOf = (...bytes: number[]) => new Blob([new Uint8Array(bytes)])
const zip = [0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]
const pdf = [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]

describe('по чему узнаётся содержимое', () => {
  it('zip — любой из трёх заголовков', () => {
    expect(sniff(new Uint8Array(zip))).toBe('zip')
    expect(sniff(new Uint8Array([0x50, 0x4b, 0x05, 0x06]))).toBe('zip')
    expect(sniff(new Uint8Array([0x50, 0x4b, 0x07, 0x08]))).toBe('zip')
  })

  it('pdf — по `%PDF-`', () => {
    expect(sniff(new Uint8Array(pdf))).toBe('pdf')
  })

  it('что угодно иное — не узнано, и это НЕ «подойдёт»', () => {
    expect(sniff(new Uint8Array([0, 0, 0, 0]))).toBeNull()
    expect(sniff(new Uint8Array([]))).toBeNull()
    // Почти zip: одна буква из двух. Проверка по префиксу, а не по «содержит».
    expect(sniff(new Uint8Array([0x50, 0x00, 0x03, 0x04]))).toBeNull()
  })
})

describe('совпадают ли байты с именем', () => {
  it('⚠⚠ PDF под именем .docx — не совпадает', async () => {
    // Ровно тот случай, ради которого проверка и заведена: разборщик выбирается по
    // имени, и без неё OOXML-распаковщик получал бы PDF.
    expect(await bytesMatchTheName(blobOf(...pdf), 'отчёт.docx')).toBe(false)
  })

  it('честный docx — совпадает', async () => {
    expect(await bytesMatchTheName(blobOf(...zip), 'отчёт.docx')).toBe(true)
  })

  it('весь OOXML — это zip', async () => {
    for (const name of ['книга.xlsx', 'книга.xlsm', 'доклад.pptx']) {
      expect(await bytesMatchTheName(blobOf(...zip), name)).toBe(true)
      expect(await bytesMatchTheName(blobOf(...pdf), name)).toBe(false)
    }
  })

  it('честный pdf — совпадает, а zip под его именем — нет', async () => {
    expect(await bytesMatchTheName(blobOf(...pdf), 'смета.pdf')).toBe(true)
    expect(await bytesMatchTheName(blobOf(...zip), 'смета.pdf')).toBe(false)
  })

  it('⚠ расширение без известной подписи вопроса не задаёт', async () => {
    // Выдумывать отказ там, где ждать нечего, нельзя: `.txt` и `.md` бывают любыми.
    for (const name of ['записка.txt', 'readme.md', 'данные.json', 'безымянный']) {
      expect(await bytesMatchTheName(blobOf(0, 1, 2, 3), name)).toBe(true)
    }
  })

  it('обрезанный и пустой файл не проходят за архив', async () => {
    expect(await looksLike(blobOf(0x50, 0x4b), 'zip')).toBe(false)
    expect(await looksLike(new Blob([]), 'zip')).toBe(false)
  })
})
