/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import llamaCppMark from '@/assets/llamacpp.svg'
import lmStudioMark from '@/assets/lmstudio.svg'
import { cn } from '@/lib/utils'
import type { LocalModelProvider } from './local-providers'

const marks = { llamacpp: llamaCppMark, lmstudio: lmStudioMark } as const

/**
 * The mark for a local inference engine, shared by the connection list and the model
 * rows so one engine never shows two different faces.
 *
 * Drawn as a mask rather than an `<img>`, so the glyph takes the current text colour in
 * both themes — the technique `ProviderBrandLogo` already uses for Otari.
 */
export const LocalEngineMark = ({ provider, className }: { provider: LocalModelProvider; className?: string }) => (
  <span
    aria-hidden="true"
    className={cn('inline-block size-5 shrink-0 bg-current', className)}
    style={{ mask: `url("${marks[provider]}") center / contain no-repeat` }}
  />
)
