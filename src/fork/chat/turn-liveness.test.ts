/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import { describe, expect, it } from 'bun:test'
import { createTurnLiveness, hasOpenToolCall } from './turn-liveness'

const answering = (...parts: { type: string; state?: string; text?: string }[]) => [
  { role: 'user', parts: [{ type: 'text', text: 'go' }] },
  { role: 'assistant', parts },
]

describe('hasOpenToolCall', () => {
  /*
   * The case this exists for: `delegate` arrives as an ACP tool call and stays
   * open while synchronous delegates run, producing nothing. Measuring the
   * turn's duration instead killed it at two minutes, and the agent logged the
   * client as having interrupted.
   */
  it('counts a tool call that has been made and has no result yet', () => {
    expect(hasOpenToolCall(answering({ type: 'dynamic-tool', state: 'input-available' }))).toBe(true)
    expect(hasOpenToolCall(answering({ type: 'tool-delegate', state: 'input-streaming' }))).toBe(true)
  })

  it('does not count one that finished, either way', () => {
    expect(hasOpenToolCall(answering({ type: 'dynamic-tool', state: 'output-available' }))).toBe(false)
    expect(hasOpenToolCall(answering({ type: 'dynamic-tool', state: 'output-error' }))).toBe(false)
  })

  /* A turn that stopped mid-answer with nothing open is what the watchdog is for. */
  it('does not count a half-written answer', () => {
    expect(hasOpenToolCall(answering({ type: 'text', text: 'half an answ' }))).toBe(false)
  })

  it('ignores anything that is not the assistant answering', () => {
    expect(hasOpenToolCall([{ role: 'user', parts: [{ type: 'text' }] }])).toBe(false)
    expect(hasOpenToolCall([])).toBe(false)
  })
})

/*
 * ⚠⚠ Замерено на пилоте: восемь отмен из тридцати, ровно на 600,0 с. Сторож
 * просыпается раз в окно и спрашивает «открыт ли вызов инструмента ПРЯМО
 * СЕЙЧАС». Агент, который думает по 150–300 секунд на шаг, между вызовами
 * ничего не держит открытым — и попадание момента проверки в такую паузу
 * означает отмену хода, который всё это время работал. Лечится признаком
 * ЖИЗНИ (двигался ли ход с прошлой проверки), а не более широким окном:
 * окно только отодвигает ту же случайность.
 */
describe('turnProgressed', () => {
  const assistant = (parts: { type: string; state?: string; text?: string }[]) => [
    { role: 'user', parts: [] },
    { role: 'assistant', parts },
  ]

  it('ход, добавивший содержание между проверками, считается живым', () => {
    const alive = createTurnLiveness()
    alive(assistant([{ type: 'text', text: 'раз' }]))

    expect(alive(assistant([{ type: 'text', text: 'раз и два' }]))).toBe(true)
  })

  it('законченный вызов инструмента — тоже движение, хотя открытого нет', () => {
    const alive = createTurnLiveness()
    alive(assistant([{ type: 'dynamic-tool', state: 'input-available' }]))

    expect(alive(assistant([{ type: 'dynamic-tool', state: 'output-available' }]))).toBe(true)
  })

  it('ход, не изменившийся за окно, живым не считается', () => {
    const alive = createTurnLiveness()
    const frozen = assistant([{ type: 'text', text: 'раз' }])
    alive(frozen)

    expect(alive(frozen)).toBe(false)
  })

  it('открытый вызов держит ход живым, даже если он ничего не добавил', () => {
    const alive = createTurnLiveness()
    const waiting = assistant([{ type: 'dynamic-tool', state: 'input-available' }])
    alive(waiting)

    expect(alive(waiting)).toBe(true)
  })
})
