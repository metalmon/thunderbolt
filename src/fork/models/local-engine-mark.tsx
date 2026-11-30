/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import llamaCppMark from '@/assets/llamacpp.svg'
import lmStudioMark from '@/assets/lmstudio.png'
import { cn } from '@/lib/utils'
import type { LocalModelProvider } from './local-providers'

/**
 * Each engine's own mark, shared by the connection list and the model rows so one engine
 * never shows two different faces.
 *
 * The two are drawn differently because the vendors publish them differently:
 *
 * - **llama.cpp** ships a monochrome geometric SVG (`ui/lib/ui/static/favicon.svg` in
 *   `ggml-org/llama.cpp`, MIT). Drawn as a mask, so it takes the current text colour and
 *   stays legible on both grounds — the technique `ProviderBrandLogo` uses for Otari.
 * - **LM Studio** publishes no SVG at any predictable path; the logo their own JSON-LD
 *   declares is a 192×192 PNG of a purple tile. It is a colour mark on an opaque
 *   background, so it is drawn as an image, exactly as the OpenAI and Exa marks are, and
 *   deliberately not inverted in dark mode — the tile carries its own ground.
 */
export const LocalEngineMark = ({ provider, className }: { provider: LocalModelProvider; className?: string }) =>
  provider === 'llamacpp' ? (
    <span
      aria-hidden="true"
      className={cn('inline-block size-5 shrink-0 bg-current', className)}
      style={{ mask: `url("${llamaCppMark}") center / contain no-repeat` }}
    />
  ) : (
    <img src={lmStudioMark} alt="" className={cn('size-5 shrink-0 rounded-[4px]', className)} />
  )
