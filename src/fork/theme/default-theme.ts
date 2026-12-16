/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md / CLAUDE.md: additive fork surface). */

/**
 * Which theme applies when, in order of who gets the last word.
 *
 * Three sources and a fixed precedence: what the person chose, then what the
 * operator declared in branding (`/config`), then the product's own answer for
 * "nobody has said anything".
 *
 * That last one is `system`, and it was `paper` until 16.12.2026. The reason
 * recorded for `paper` was that an install with no server would otherwise follow
 * the OS, and a user who had only ever seen Paper would read a dark window as
 * broken colours. Two measurements undercut it:
 *
 * - `/config` is persisted (`config-store.ts`, zustand `persist`), so after one
 *   successful fetch the operator's choice survives a restart and a lost network.
 *   The fallback applies to an install that has never connected, not to one that
 *   lost its server.
 * - whichever constant sits here, the appearance still changes when the operator's
 *   value is absent and then arrives. `paper` does not prevent that; it only picks
 *   a different direction. On a deployment whose operator declares `system`, a
 *   `paper` fallback is itself the jump — the first launch is warm, every later one
 *   follows the OS.
 *
 * Following the OS is also the platform convention, which is what a person who has
 * chosen nothing is most likely expecting.
 */

import type { Theme } from '@/lib/theme-provider'

/**
 * Resolve the theme in force.
 *
 * @param chosen - the person's own pick, or null when they have never picked
 * @param operator - `defaultThemeMode` from the operator's branding, if any
 */
export const resolveTheme = (chosen: Theme | null | undefined, operator: Theme | null | undefined): Theme =>
  chosen ?? operator ?? 'system'
