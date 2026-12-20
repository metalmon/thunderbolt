/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import { getPlatform } from '@/lib/platform'

/**
 * Whether a FOREIGN document (a local `.html` the user opened) may run its own scripts.
 *
 * Why Linux is the one refusal. `src-tauri/src/sandbox.rs` records that the sandboxed
 * frame does receive `__TAURI_INTERNALS__`, and that commands stay unreachable only
 * because both IPC transports are dead: the fetch transport by our own CSP
 * (`default-src 'none'`, no `connect-src`), and the postMessage transport because
 * WebView2 and WKWebView do not deliver it to native from an opaque-origin sub-frame.
 * That second invariant is named for those two engines and NOT for WebKitGTK, which
 * upstream states cannot tell which frame sent an IPC message at all. On Linux, then,
 * only our CSP is load-bearing.
 *
 * ⚠ This does not make Linux safe, and it is not claimed to: agent-authored artifacts
 * already run scripts in this same frame on every platform, so the exposure predates
 * this viewer. What the refusal buys is that a document of FOREIGN authorship does not
 * widen it. The document still renders; only its scripts are off.
 *
 * ⚠⚠ On the sync that brings upstream `43a23d681` ("Merge commit from fork" — their
 * security fix for this), REPLACE this check with `!previewsBlockedByEngine()` from
 * `@/lib/browser-panel`, which also covers unpatched macOS and WebView2 and is backed
 * by their native refusal in `navigation_guard.rs`. That second half is deliberately
 * not reproduced here: without the native guard it would be a claim we cannot keep.
 *
 * @param platformOf Injected for the tests; the app always uses the real one.
 */
export const foreignScriptsAllowed = (platformOf: typeof getPlatform = getPlatform): boolean =>
  platformOf() !== 'linux'
