/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Trans } from '@lingui/react/macro'
import type { RefObject } from 'react'

import { EmbeddedSurfaceStatus } from '@/components/embedded'
import type { MiniAppBridgeStatus } from './use-mini-app-bridge'
import type { MiniAppDefinition } from './registry'

type MiniAppFrameProps = {
  app: MiniAppDefinition
  frameRef: RefObject<HTMLIFrameElement | null>
  status: MiniAppBridgeStatus
  /** Re-arms the handshake when a new document commits in the frame. */
  onFrameLoad: () => void
  /** Loads the app again after it failed to arrive. */
  onRetry: () => void
}

/**
 * The embedded app itself.
 *
 * **On `allow-same-origin` next to `allow-scripts`:** `src/artifacts/verify-html.ts`
 * warns never to combine the two, and that warning is correct *there* — artifact
 * HTML is injected via `srcdoc`, so granting same-origin would give agent-written
 * code Thunderbolt's own origin and full access to our storage and cookies. A mini
 * app is loaded from a different origin over the network, so `allow-same-origin`
 * grants it nothing but *its own* origin, which it needs for storage, cookies and
 * same-origin fetches. Removing it here would break every real app; the pairing is
 * deliberate.
 *
 * **On the empty `allow` and WebMCP's `tools` feature:** a Mini App's tools reach
 * us over the bridge, read out of the frame's own `document.modelContext` from
 * *inside* it (`miniapps/sdk/src/model-context.ts`) and forwarded by postMessage.
 * That needs no permissions-policy grant. `allow="tools"` does something else:
 * it lets an agent in the *embedder* — the browser's, not ours — discover and
 * call tools across the frame boundary. Granting it would route a customer app's
 * tools around the host-side approval prompt, to a caller Thunderbolt has no
 * relationship with. So it stays denied, along with
 * everything else.
 *
 * **On `credentialless`:** the web build is cross-origin isolated, so a frame
 * whose document does not itself send `Cross-Origin-Embedder-Policy` is refused
 * outright — `ERR_BLOCKED_BY_RESPONSE`, an empty surface, and a handshake that
 * simply never starts. Demanding COEP from every mini app would put the burden
 * on their authors for our isolation, and it is not even in their gift: a COEP
 * document cannot frame anything that lacks COEP, so any app embedding a third
 * party of its own (an office editor, a map, a player) cannot comply. A
 * credentialless frame satisfies the requirement from our side instead, and it
 * does so by dropping the ambient cookies this very component already says it
 * does not want: the app gets a fresh, empty credential store, and is still
 * identified by its registry entry.
 */
/** Not in `@types/react` yet; spelled once rather than augmenting React's types. */
const credentialless = { credentialless: '' } as Record<string, string>

export const MiniAppFrame = ({ app, frameRef, status, onFrameLoad, onRetry }: MiniAppFrameProps) => (
  <div className="relative flex-1 w-full overflow-hidden">
    <iframe
      ref={frameRef}
      src={app.url}
      onLoad={onFrameLoad}
      title={app.name}
      className="w-full h-full border-0 bg-background"
      // `allow-popups-to-escape-sandbox` applies to the window the guest OPENS, not to
      // this frame: opening one is already allowed above, and what may be embedded at all
      // is decided by the MINI_APPS registry. Without it a popup inherits the sandbox, and
      // a sandboxed document gets no PDF viewer — so the document editor's Print, which
      // hands a rendered PDF to window.open, died as ERR_BLOCKED_BY_CLIENT before a single
      // request left the browser. Measured on the pilot stand against ONLYOFFICE.
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
      // No referrer and no ambient credentials: the app is identified by its
      // registry entry, not by whatever cookies the browser happens to hold.
      referrerPolicy="no-referrer"
      // `unload` is the one grant, and it is not a capability: Chrome gates the
      // legacy unload handler behind permissions policy, and a denied frame
      // loses the "you have unsaved changes" prompt on tab close. The document
      // editor registers one. Nothing is reachable through it — it fires on the
      // way out — so the rule above ("everything else denied") is unchanged.
      allow="unload"
      {...credentialless}
    />
    {status !== 'ready' && (
      <EmbeddedSurfaceStatus
        name={app.name}
        state={status === 'connecting' ? 'waiting' : 'failed'}
        onRetry={onRetry}
        detail={
          status === 'unsupported' ? (
            <Trans>This mini app uses an outdated SDK. Ask its maintainer to update the SDK and redeploy it.</Trans>
          ) : (
            <Trans>
              Nothing completed the handshake at {app.url}. Check that the app is running, and that it allows this
              origin in its <code>frame-ancestors</code>.
            </Trans>
          )
        }
      />
    )}
  </div>
)
