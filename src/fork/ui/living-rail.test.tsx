/* Copyright (c) 2026 Okta Plus. All rights reserved.
 * Fork-owned module. Not part of the upstream MPL-2.0 work. */

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'bun:test'

import { LivingRail } from './living-rail'

afterEach(cleanup)

/** Ширина чернил в процентах, как её поставил компонент. */
const inkWidth = (container: HTMLElement): string | null => {
  const ink = container.querySelector('i')
  return ink ? (ink as HTMLElement).style.width : null
}

const isDotted = (container: HTMLElement): boolean => {
  const track = container.querySelector('div > div:nth-of-type(2)') as HTMLElement | null
  return (track?.style.backgroundImage ?? '').includes('repeating-linear-gradient')
}

describe('мера есть', () => {
  it('доля считается самим элементом и проговаривается словами', () => {
    const { container } = render(
      <LivingRail label="Индексация" progress={{ kind: 'measured', done: 42, total: 100 }} />,
    )

    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('42')
    expect(inkWidth(container)).toBe('42%')
    expect(isDotted(container)).toBe(false)
  })

  it('⚠ доля больше единицы не рисует рейку длиннее себя', () => {
    // Рассинхрон счётчиков у источника не должен становиться 140 % на экране.
    const { container } = render(
      <LivingRail label="Индексация" progress={{ kind: 'measured', done: 140, total: 100 }} />,
    )

    expect(inkWidth(container)).toBe('100%')
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('100')
  })

  it('отрицательное «сделано» не уводит чернила влево', () => {
    const { container } = render(
      <LivingRail label="Индексация" progress={{ kind: 'measured', done: -5, total: 100 }} />,
    )

    expect(inkWidth(container)).toBe('0%')
  })
})

describe('⚠⚠ меры нет', () => {
  it('нулевой знаменатель читается как «меры нет», а НЕ как ноль процентов', () => {
    // Ровно та ловушка, о которой пишет glossa про свой `Progress`: сторож «ноль
    // значит неизвестно» молча рисует 0/0. Здесь он обязан дать пунктир.
    const { container } = render(<LivingRail label="Индексация" progress={{ kind: 'measured', done: 0, total: 0 }} />)

    expect(isDotted(container)).toBe(true)
    expect(inkWidth(container)).toBeNull()
    expect(screen.getByRole('progressbar').hasAttribute('aria-valuenow')).toBe(false)
    expect(screen.queryByText(/%/)).toBeNull()
  })

  it('нечисло знаменателем тоже не шкала', () => {
    const { container } = render(
      <LivingRail label="Индексация" progress={{ kind: 'measured', done: 1, total: Number.NaN }} />,
    )

    expect(isDotted(container)).toBe(true)
    expect(screen.queryByText(/%/)).toBeNull()
  })

  it('значение берётся у вызывающего и показывается как есть', () => {
    const { container } = render(
      <LivingRail label="Индексация" progress={{ kind: 'unmeasured', value: '1 240 файлов' }} />,
    )

    expect(screen.getByText('1 240 файлов')).toBeTruthy()
    expect(isDotted(container)).toBe(true)
  })

  it('без значения рейка всё равно пунктирная', () => {
    const { container } = render(<LivingRail label="В очереди" progress={{ kind: 'unmeasured' }} />)

    expect(screen.getByText('В очереди')).toBeTruthy()
    expect(isDotted(container)).toBe(true)
  })
})

describe('отказ', () => {
  it('прогрессом не объявляется и рвёт рейку', () => {
    const { container } = render(<LivingRail label="Нет доступа" progress={{ kind: 'failed' }} />)

    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.getByRole('status')).toBeTruthy()
    expect(isDotted(container)).toBe(true)
    expect(inkWidth(container)).toBeNull()
  })
})

describe('кончилось', () => {
  it('⚠ читается полным цветом: гаснет уход, а не покой', () => {
    const { container } = render(<LivingRail label="Готово" progress={{ kind: 'complete', value: '12 480' }} />)

    expect(inkWidth(container)).toBe('100%')
    expect(isDotted(container)).toBe(false)
    // Никакой приглушённости у самого состояния: за исчезновение отвечает уход.
    const root = container.firstElementChild as HTMLElement
    expect(root.className).not.toContain('opacity')
  })
})
