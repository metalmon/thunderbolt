/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { GradientLock } from '@/components/ui/gradient-lock'
import { cn } from '@/lib/utils'
import { Trans } from '@lingui/react/macro'

/**
 * Confidential-model indicator: the gradient lock keeps the brand sweep, the word
 * is set solid.
 *
 * ⚠ The word used to be transparent text clipped out of the same gradient. Inside a
 * closed perimeter this is the single most consequential label in the product — it
 * is how a person knows the conversation is going through a confidential model — and
 * it was drawn with the weakest typographic device available: `text-transparent`
 * over `bg-clip-text`, which fringes at subpixel sizes, degrades under screen
 * magnification, and leaves nothing at all if the background image fails to paint.
 * A status indicator does not get to be decorative.
 *
 * The lock's own SVG gradient still spans the badge's total width (~52px = 89 viewBox
 * units at the 14px icon size), so it samples the gold lead-in. Used in the model
 * selector dropdown and the models settings page.
 */
export const PrivateBadge = ({ className }: { className?: string }) => (
  <span className={cn('flex items-center gap-1', className)}>
    <GradientLock className="size-3.5" gradientEndX={89} />
    <span className="text-[length:var(--font-size-sm)] font-medium text-brand">
      <Trans>Private</Trans>
    </span>
  </span>
)
