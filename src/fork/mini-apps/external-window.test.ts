/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

import { describe, expect, test } from 'bun:test'
import { isMiniAppOrigin } from './external-window'

const apps = ['https://backend.volt.oktaplus.ru:3443/panel?v=3', 'https://backend.volt.oktaplus.ru:3600/']

describe('isMiniAppOrigin', () => {
  test('адрес того же происхождения, что мини-апп, открывается снаружи', () => {
    expect(isMiniAppOrigin('https://backend.volt.oktaplus.ru:3443/printfile/1/a.pdf', apps)).toBe(true)
  })

  test('тот же узел с другим портом отвергается', () => {
    expect(isMiniAppOrigin('https://backend.volt.oktaplus.ru:3444/printfile/1/a.pdf', apps)).toBe(false)
  })

  test('тот же узел по другой схеме отвергается', () => {
    expect(isMiniAppOrigin('http://backend.volt.oktaplus.ru:3443/printfile/1/a.pdf', apps)).toBe(false)
  })

  test('чужое происхождение отвергается', () => {
    expect(isMiniAppOrigin('https://example.com/printfile/1/a.pdf', apps)).toBe(false)
  })

  test('пустой реестр отвергает всё', () => {
    expect(isMiniAppOrigin('https://backend.volt.oktaplus.ru:3443/printfile/1/a.pdf', [])).toBe(false)
  })

  test('схема не http(s) отвергается', () => {
    expect(isMiniAppOrigin('javascript:alert(1)', apps)).toBe(false)
    expect(isMiniAppOrigin('file:///etc/passwd', apps)).toBe(false)
    expect(isMiniAppOrigin('data:text/html,<script>1</script>', apps)).toBe(false)
  })

  test('неразбираемый адрес отвергается без исключения', () => {
    expect(isMiniAppOrigin('не адрес', apps)).toBe(false)
    expect(isMiniAppOrigin('', apps)).toBe(false)
  })

  test('негодная запись реестра не роняет проверку и не разрешает лишнего', () => {
    expect(isMiniAppOrigin('https://backend.volt.oktaplus.ru:3443/x', ['', 'не адрес'])).toBe(false)
    expect(isMiniAppOrigin('https://backend.volt.oktaplus.ru:3443/x', ['не адрес', apps[0]])).toBe(true)
  })

  test('подставное имя с учётными данными не выдаёт себя за мини-апп', () => {
    expect(isMiniAppOrigin('https://backend.volt.oktaplus.ru:3443@evil.example/x', apps)).toBe(false)
  })
})
