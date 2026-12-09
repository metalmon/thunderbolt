/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

/**
 * Fork: build-time switch for the «Вольт CLI» row on the Agents screen.
 *
 * The row offers a terminal agent that an ordinary office machine cannot yet
 * run usefully: on Windows its shell tool needs a real `bash.exe` (Git for
 * Windows, Cygwin, MSYS2 or WSL) and throws without one, and with no model
 * reachable there is nothing for it to think with. Offering it anyway spends
 * the operator's attention on a path that ends in an error message. Hidden
 * until the binary earns the row.
 *
 * ⚠ Hidden, not removed: `VITE_CLI_AGENT_ENABLED=false` takes the row out of a
 * build, and every line behind it — the row, the detail panel, the installer
 * command — stays in the tree and keeps compiling. Deleting the code would make
 * bringing it back a merge against upstream rather than a one-line change to a
 * deployment.
 *
 * Opt-out rather than opt-in, matching {@link isUpdaterEnabled} beside it: an
 * unset variable keeps the row, so upstream's own behaviour and any build that
 * never heard of this flag are unaffected. Only the exact string `false`
 * disables it — `'False'`, `'0'` and `''` are how a shell or a CI form mangles
 * a value, and reading those as "off" would turn a typo into a missing feature.
 */
export const isCliAgentEnabled = (): boolean => import.meta.env.VITE_CLI_AGENT_ENABLED !== 'false'
