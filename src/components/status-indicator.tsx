/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { cn } from '@/lib/utils'
import type { FC } from 'react'

/**
 * Simple status indicator dot used across the application to visualise
 * connectivity state (online/offline/connecting, …).
 *
 * @example
 *   <StatusIndicator status="online" />
 */
/** Every visualisable state, in display order — the type derives from this
 *  array so stories/docs that enumerate states can't silently miss one. */
export const statusStates = [
  'online',
  'offline',
  'connected',
  'disconnected',
  'connecting',
  'error',
  'neutral',
  // Fork: a server can be reachable and still give nothing — a bridge holds
  // every message until a person approves. Painting that "connected" is how a
  // dead panel came to look like success.
  'awaiting-approval',
  'no-answer',
] as const

export type StatusState = (typeof statusStates)[number]

export type StatusIndicatorProps = {
  /**
   * The current state that should be visualised.
   */
  status: StatusState
  /**
   * Visual size variant. `sm` renders a 0.5rem dot, `md` a 0.75rem dot and
   * `lg` a 1rem dot. Defaults to `md`.
   */
  size?: 'sm' | 'md' | 'lg'
  /**
   * Optional additional Tailwind classes.
   */
  className?: string
}

const sizeClasses: Record<NonNullable<StatusIndicatorProps['size']>, string> = {
  sm: 'w-2 h-2',
  md: 'w-3 h-3',
  lg: 'w-4 h-4',
}

const stateClasses: Record<StatusState, string> = {
  online: 'bg-success',
  connected: 'bg-success',
  offline: 'bg-destructive',
  disconnected: 'bg-destructive',
  connecting: 'bg-warning',
  error: 'bg-destructive',
  neutral: 'bg-muted-foreground/30',
  // Fork: waiting on a person is waiting, not failure — same colour as
  // `connecting`. Silence past the deadline is a dead end the operator must act
  // on, so it reads as a fault.
  'awaiting-approval': 'bg-warning',
  'no-answer': 'bg-destructive',
}

export const StatusIndicator: FC<StatusIndicatorProps> = ({ status, size = 'md', className }) => {
  return (
    <span
      className={cn('inline-block rounded-full flex-shrink-0', sizeClasses[size], stateClasses[status], className)}
    />
  )
}
