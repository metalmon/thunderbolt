/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { nativeFetch } from '@/lib/native-fetch'
import { isTauri } from '@tauri-apps/api/core'
import type { FetchFn } from '@/lib/proxy-fetch'

/**
 * How a local inference server is reached: natively on the desktop, always.
 *
 * Measured, not assumed. **LM Studio sends no `Access-Control-Allow-Origin` at all** —
 * neither on `/api/v1/models` nor on `/v1/models` — unless its own CORS switch is turned
 * on, and that switch is off by default. A webview fetch is therefore blocked by the
 * browser before it leaves, and the app can only report that the server has no models,
 * which is indistinguishable from our own bug. (llama.cpp has no such problem: its
 * default is `cors_origins = "*"` with credentials, so it echoes the Origin back.)
 *
 * Making the user find that switch is not a fix: on someone else's stand we do not
 * control LM Studio's settings at all. Native HTTP is what `src/lib/fetch.ts` exists for
 * — "handles CORS issues by routing through Tauri" — and it loosens nothing here: the
 * Tauri HTTP scope already allows every http and https host and port, the address is one
 * the user typed themselves, and
 * a loopback `custom` model already takes this path.
 *
 * On the web there is no native path, so LM Studio without its switch simply cannot be
 * reached from a browser. One more reason these providers stay desktop-only until the
 * https-to-LAN question is measured by hand.
 *
 * `isTauri` comes straight from the Tauri core rather than `@/lib/platform`, which
 * reaches the database module behind it — this is imported from `src/ai/fetch.ts`, and a
 * provider connection must not drag the storage layer in with it.
 */
export const localServerFetch = (fallback: FetchFn): FetchFn =>
  isTauri()
    ? Object.assign((input: RequestInfo | URL, init?: RequestInit) => nativeFetch(input, init), {
        preconnect: async () => false,
      })
    : fallback
