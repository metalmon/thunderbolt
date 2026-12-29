/* Copyright (c) 2026 Okta Plus. All rights reserved.
 * Fork-owned module. Not part of the upstream MPL-2.0 work. */

/**
 * Живая рейка — элемент для любого «что-то делается».
 *
 * Слово, значение и линейка под ними. Ни рамки, ни заливки, ни тени, ни крутилки:
 * в системе уже есть «Рейка», это её живая форма. Образец и разбор —
 * `dev-local/design/`, одобрено заказчиком 25.12.2026.
 *
 * ⭐⭐ ФАКТУРА РЕЙКИ ГОВОРИТ, ЕСТЬ ЛИ У НАС МЕРА. В этом весь элемент:
 *
 * | фактура   | состояние    | значит                                   |
 * |-----------|--------------|------------------------------------------|
 * | пунктир   | `unmeasured` | шкалы нет — знаменателя не существует     |
 * | сплошная  | `measured`   | доля настоящая                            |
 * | рваная    | `failed`     | не вышло                                  |
 * | полная    | `complete`   | кончилось                                 |
 *
 * ⚠⚠ Долю считает САМ элемент, из `done` и `total`. Это не ленность вызывающего,
 * а единственное место, где её можно не соврать: вызывающему нечего передать,
 * кроме двух чисел, и выдумать процент он уже не может. Поэтому `measured` и
 * `unmeasured` — РАЗНЫЕ ветви размеченного объединения, а не одно поле с
 * необязательным `total`: «необязательный знаменатель» — это и есть приглашение
 * нарисовать шкалу там, где её нет.
 *
 * ⚠ `total <= 0` читается как «меры нет», а не как ноль процентов. Так же пишет и
 * glossa про свой `Progress`: «a 0-means-unknown sentinel would have been the
 * easier API and the one that silently renders 0/0» (`docs/embedding.md`).
 *
 * ⚠ Значение у `unmeasured` отдаёт ВЫЗЫВАЮЩИЙ: это может быть время, число
 * просмотренных файлов — что угодно, чего элемент не знает. Проценты он не
 * принимает по построению.
 *
 * ⚠ Для прошедшего времени НЕ брать `useFormatters().duration`: он отдаёт задержку
 * («12.0s», «3600.0s») и для прохода на минуты врёт видом. Нужен свой формат у
 * вызывающего.
 */

import { useLingui } from '@lingui/react/macro'
import type { ReactNode } from 'react'

import { useFormatters } from '@/i18n/use-formatters'
import { cn } from '@/lib/utils'

/** Что рейка показывает. Разные ветви — разные фактуры; смешать их нельзя. */
export type RailProgress =
  /** Мера есть: доля настоящая. */
  | { kind: 'measured'; done: number; total: number }
  /** Меры нет. `value` — то, что вызывающий знает честно (время, счёт). */
  | { kind: 'unmeasured'; value?: ReactNode }
  /** Не вышло. */
  | { kind: 'failed' }
  /** Кончилось. Гаснет УХОД, а не покой: пока состояние есть, оно читается. */
  | { kind: 'complete'; value?: ReactNode }

type LivingRailProps = {
  /** Одно слово, существительное: «Индексация», не «Разбираю». */
  label: ReactNode
  progress: RailProgress
  className?: string
}

/** Доля в [0, 1], или `null` — тогда меры нет, какие бы числа ни пришли. */
const fractionOf = (done: number, total: number): number | null => {
  if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0) {
    return null
  }
  return Math.min(1, Math.max(0, done / total))
}

/**
 * Пунктирная рейка. Утилитой это не выражается: у нас нет токена на штриховую
 * волосяную линию, а прятать цвет в произвольное значение Tailwind — значит увести
 * его из-под `contrast.test.ts`. Переменная подставляется, значение остаётся токеном.
 */
const dotted = (color: string) => ({
  backgroundImage: `repeating-linear-gradient(90deg, ${color} 0 3px, transparent 3px 6px)`,
})

export const LivingRail = ({ label, progress, className }: LivingRailProps) => {
  const { t } = useLingui()
  const formatters = useFormatters()

  const fraction = progress.kind === 'measured' ? fractionOf(progress.done, progress.total) : null
  // ⚠ Мера, которой не оказалось, не притворяется нулём: рейка становится пунктирной,
  // а значение исчезает. Иначе человек прочитал бы «0 %» как измерение.
  const measured = fraction !== null
  const failed = progress.kind === 'failed'
  const complete = progress.kind === 'complete'

  const value = measured
    ? formatters.percent(fraction)
    : progress.kind === 'unmeasured' || progress.kind === 'complete'
      ? progress.value
      : undefined

  const filled = complete ? 1 : (fraction ?? 0)

  return (
    <div
      className={cn('inline-block align-bottom', className)}
      // Неопределённый ход — это `progressbar` без `aria-valuenow`, так предписывает
      // ARIA. Отказ прогрессом не является вовсе и объявляется состоянием.
      role={failed ? 'status' : 'progressbar'}
      aria-valuemin={measured ? 0 : undefined}
      aria-valuemax={measured ? 100 : undefined}
      aria-valuenow={measured ? Math.round(fraction * 100) : undefined}
    >
      <div
        className={cn(
          // ⚠ `sm`, а не `xs`, и это РАЗМЕР ИЗ ОБРАЗЦА, а не вкус: в
          // `dev-local/design/living-rail.html` строка рейки 12 px — ровно столько же,
          // сколько путь под именем папки и правая колонка карточки. Встроена она была
          // на `xs` (10 px на настольном), то есть на шаг мельче всего, рядом с чем
          // стоит, — и единственное живое на экране оказалось самым мелким на нём.
          'flex items-baseline gap-2 text-[length:var(--font-size-sm)]',
          failed ? 'text-destructive' : 'text-muted-foreground',
        )}
      >
        <span>{label}</span>
        {value !== undefined && value !== null && (
          <span className={cn('ml-2 tabular-nums', failed ? 'text-destructive' : 'text-foreground')}>{value}</span>
        )}
      </div>
      <div
        className={cn('relative mt-1.5 h-px overflow-hidden', measured || complete ? 'bg-border' : null)}
        style={
          failed ? dotted('var(--color-destructive)') : measured || complete ? undefined : dotted('var(--color-border)')
        }
      >
        {(measured || complete) && (
          <i
            aria-hidden
            className="absolute inset-y-0 left-0 block bg-muted-foreground transition-[width] duration-500 motion-reduce:transition-none"
            style={{ width: `${filled * 100}%` }}
          />
        )}
      </div>
      {/* Доля проговаривается словами: по одной линейке её не прочитать. */}
      {measured && <span className="sr-only">{t`Done ${formatters.percent(fraction)}`}</span>}
    </div>
  )
}
