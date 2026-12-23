/* Copyright (c) 2026 Okta Plus. All rights reserved.
 * Fork-owned module. Not part of the upstream MPL-2.0 work. */

/* См. ./sniffed-preview-kind.ts */

import { describe, expect, it } from 'bun:test'
import { previewKindFromBytes } from './sniffed-preview-kind'

/** Снифнутые типы ровно в том виде, в каком их отдаёт glossa (`extract::sniff`). */
const ooxmlDocx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const ole = 'application/x-ole-storage'

describe('просмотрщик выбирается по снифнутому типу, а не по имени файла', () => {
  // Приёмка 10. Сегодня такой файл уходит в разборщик OOXML, не находит там zip и
  // получает «возможно, повреждён» — при том что это исправный PDF.
  it('PDF под именем .docx показывается как PDF', () => {
    expect(previewKindFromBytes('application/pdf', 'docx')).toBe('pdf')
  })

  // Приёмка 12. RTF под именем .docx — штатная выгрузка систем документооборота.
  it('RTF под именем .docx показывается как текст', () => {
    expect(previewKindFromBytes('application/rtf', 'docx')).toBe('text')
    expect(previewKindFromBytes('text/rtf', 'docx')).toBe('text')
  })

  // Приёмка 11. Зашифрованный OOXML — это контейнер OLE: он начинается не с `PK`,
  // а с `D0 CF 11 E0`.
  it('OLE под именем OOXML — документ под паролем, а не повреждённый', () => {
    expect(previewKindFromBytes(ole, 'docx')).toBe('protected')
    expect(previewKindFromBytes(ole, 'xlsx')).toBe('protected')
    expect(previewKindFromBytes(ole, 'pptx')).toBe('protected')
  })

  // ⚠⚠ Тот же OLE под именем `.doc`/`.xls`/`.ppt` — это просто старый офисный
  // формат, а вовсе не пароль. Без оглядки на имя мы бы объявили защищённым каждый
  // настоящий `.doc`, и это ложь ровно того же сорта, что и «повреждён».
  it('OLE под именем .doc паролем НЕ объявляется', () => {
    expect(previewKindFromBytes(ole, 'unsupported')).toBe('unsupported')
  })

  // Измеренный случай glossa: 114 файлов из 221 в одном корпусе.
  it('.doc, который на деле OOXML, показывается как docx', () => {
    expect(previewKindFromBytes(ooxmlDocx, 'unsupported')).toBe('docx')
  })

  // ⚠ Вложения: тип кладёт тот, кто вложил файл, и он бывает пустым или чужим.
  // Тогда решает имя — ровно как до этой правки.
  it('без снифнутого типа и при незнакомом типе решает имя', () => {
    expect(previewKindFromBytes('', 'docx')).toBe('docx')
    expect(previewKindFromBytes('application/octet-stream', 'docx')).toBe('docx')
    expect(previewKindFromBytes('', 'unsupported')).toBe('unsupported')
  })

  // Заголовок приходит и с параметрами, и в любом регистре.
  it('разбирает тип с параметрами и в верхнем регистре', () => {
    expect(previewKindFromBytes('Application/PDF; charset=binary', 'docx')).toBe('pdf')
  })
})
