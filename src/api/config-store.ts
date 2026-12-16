/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { ImageSupport, SharedModel } from '@shared/defaults/models'
import type { ModelFacts } from '@/fork/models/model-facts'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { usesLocalProviders } from '@/lib/provider-mode'

export type AppConfig = {
  /** Public authentication capabilities for servers selected at runtime. */
  authMode?: 'consumer' | 'oidc' | 'saml'
  authAllowAnonymous?: boolean
  /**
   * Fork: the iroh relay this deployment runs, if it runs one.
   *
   * ⚠ Absent means bridge connections are OFF, not "use the public n0 relays".
   * Inside a closed perimeter that old default reached the open internet
   * silently. The rule is in `@/fork/iroh/relay`.
   */
  irohRelayUrl?: string
  /**
   * Fork: whether this deployment offers the Pro lane at all.
   *
   * ⚠ Absent means OFF — local mode has no `/config`, so the field is simply
   * missing there and the lane stays shut whatever the user's own switch says.
   * Read it through `@/fork/integrations/pro-lane`, never directly.
   */
  integrationsProEnabled?: boolean
  captchaProvider?: 'none' | 'altcha'
  /**
   * Whether the deployment escrows every AK to an operator-held key (THU-804).
   * Surfaced for the deferred end-user disclosure UI; nothing reads it yet, and
   * the wrap path must never branch on it — escrow is driven solely by the
   * build-time pin (`pinnedOrgEscrowPublicKey`), since any server-supplied flag
   * or key can be a lie (THU-866, C11).
   */
  orgEscrowEnabled?: boolean
  /** Deployment-level UI capability flags from `GET /config`. Optional so an
   *  empty/offline config (standalone mode) reads as "default behavior":
   *  built-in agent shown, custom agents allowed. */
  builtInAgentEnabled?: boolean
  allowCustomAgents?: boolean
  /** Chat-only shell for public deployments; see `selectMinimalMode`. */
  minimalMode?: boolean
  /** Operator logo for the minimal-mode header; see `selectBrandLogo`. */
  brandLogoUrl?: string
  brandLogoDarkUrl?: string
  brandLogoAlt?: string
  /** Operator branding (`PublicBranding`), exactly as received. Read it only
   *  through `selectBranding` (`src/lib/branding-selectors.ts`), which validates
   *  it before it becomes CSS, hrefs or request paths. */
  branding?: unknown
  debugTranscriptsEnabled?: boolean
  /** Whether the deployment offers passkeys (sign-in and sync unlock). False or
   *  absent (an older backend) = off; the frontend hides all passkey UI. */
  passkeyEnabled?: boolean
  /** The WebAuthn RP ID passkeys are registered under. Absent = the page's hostname. */
  passkeyRpId?: string
  /** Which OAuth integrations the deployment can offer, derived server-side from
   *  whether a client id is configured. Absent (offline/standalone, or an older
   *  server) means "unknown", which the selector below treats as available so
   *  nothing disappears for a client talking to a backend that predates this. */
  oauthProviders?: { google?: boolean; microsoft?: boolean }
  /** How this deployment signs people in. Absent means an older server that does
   *  not report it, and the client falls back to what it was built with — see
   *  `@/fork/auth/deployment-auth-mode`. */
  auth?: { mode?: 'consumer' | 'oidc' | 'saml'; allowAnonymous?: boolean }
  /** Minimum semver string the server allows. Clients below this are hard-blocked
   *  until they upgrade. Absent/empty = no enforcement. */
  minAppVersion?: string
  /**
   * Fork: what the deployment's own inference endpoint says about its models,
   * right now. Deliberately NOT inside `defaults` — that set is version-gated and
   * its version is constant for a build, so a measured value placed there would
   * never reach a device that had already applied the set. Absent on a backend
   * that predates it, which is simply "nobody measured".
   */
  modelFacts?: ModelFacts
  /** Server-shipped default sets, versioned so the client can pick between
   *  server and bundled by whichever declares the higher version. See
   *  "Reconciled defaults and version bumps" in AGENTS.md. */
  defaults?: {
    models?: {
      version: number
      /**
       * TODO (fork): nothing reads this yet — decide how a deployment names its
       * default model.
       *
       * The selected-model tiebreaker (`getSelectedModelQuery` in `@/dal/models`)
       * pins the BUNDLED `defaultModelId` constant, which on this fork names a model
       * the build does not ship. Harmless today — it is only an `ORDER BY`
       * preference, so the pick falls through to name order — but it means a pilot
       * that publishes its lineup here cannot say which of those models is the
       * default one, and the first by name wins instead.
       *
       * Wiring it needs a signature change: the DAL query has no business reading
       * this store, so the preferred id should arrive as a parameter (defaulting to
       * the bundled constant) from the callers that do have config access.
       */
      defaultModelId: string
      data: SharedModel[]
      /** Absent from backends that predate it. */
      imageSupport?: Record<string, ImageSupport>
    }
  }
}

type ConfigStore = {
  config: AppConfig
  /** Transient (never persisted): true once `/config` has answered this session.
   *  Until then `config` is `{}` or last session's cache. Gates read it through
   *  `selectConfigSettled`, which also accepts a non-empty cache. */
  configLoaded: boolean
  updateConfig: (config: AppConfig) => void
  /** Transient (never persisted): set when the backend hard-rejects this build
   *  with HTTP 426. Flips the app into the upgrade blocker for the current
   *  session only — a reload re-derives the gate from `config.minAppVersion`. */
  forceUpgrade?: boolean
  /** Server-advertised minimum version carried by the 426 response, shown in the
   *  upgrade blocker. Optional — the response may omit it. */
  forceUpgradeMinVersion?: string
  setForceUpgrade: (minVersion?: string) => void
  /** Fork. Transient (never persisted): false once a `/config` fetch has FAILED
   *  this session.
   *
   *  ⚠ A failed fetch is not the same as an empty config. The cached `config`
   *  from a previous session survives and keeps answering `auth.mode`, so the
   *  app would go on believing it is an SSO deployment and send the user to an
   *  identity provider behind a server that is not there. This flag is what
   *  lets the boot path say "the server did not answer" instead. */
  configReachable: boolean
  setConfigUnreachable: () => void
}

const initialState = { config: {} as AppConfig, configLoaded: false, configReachable: true }

export const useConfigStore = create<ConfigStore>()(
  persist(
    (set) => ({
      ...initialState,
      updateConfig: (config) => set({ config, configLoaded: true, configReachable: true }),
      setConfigUnreachable: () => set({ configLoaded: true, configReachable: false }),
      setForceUpgrade: (minVersion) => set({ forceUpgrade: true, forceUpgradeMinVersion: minVersion }),
    }),
    // Persist only `config` — the transient upgrade flag must not survive a
    // reload (the reload itself is the upgrade path once the build is updated).
    // index.html's pre-paint script reads this key (src/prepaint.test.ts).
    { name: 'thunderbolt-config', partialize: (state) => ({ config: state.config }) },
  ),
)

/** Whether the UI can render deployment-gated controls (Settings toggle, skill
 *  chips, Projects, account control) without risk of flashing them in and out.
 *  A persisted config is good enough to render from immediately, since the gates
 *  read `minimalMode` from that same value; only a first-ever visit, with
 *  nothing persisted, waits for the `/config` fetch, bounded by its timeout. */
export const selectConfigSettled = (state: Pick<ConfigStore, 'config' | 'configLoaded'>): boolean =>
  state.configLoaded || Object.keys(state.config).length > 0

/** Whether the built-in Thunderbolt agent appears in the agent list. Absent
 *  config (offline/standalone) defaults to enabled, so the app always has at
 *  least the built-in to fall back on. */
export const selectBuiltInAgentEnabled = (config: AppConfig, localProviders = usesLocalProviders()): boolean =>
  localProviders || config.builtInAgentEnabled !== false

/** Whether the deployment runs in minimal mode (`MINIMAL_MODE=true`): the
 *  chat-only shell for public deployments. It hides Settings and its routes, the
 *  starter skill chips, Projects, the account/cloud control, the header's agent pill and
 *  the Settings destinations in the palette and search. Slash commands are off too:
 *  `/` is plain text, and no skill is offered to any agent. Absent means off. Role-based visibility is
 *  expected to replace this predicate. */
export const selectMinimalMode = (config: AppConfig, localProviders = usesLocalProviders()): boolean =>
  !localProviders && config.minimalMode === true

/** The operator's header logo, or null when `BRAND_LOGO_URL` is unset. Dark
 *  falls back to the light URL; `alt` is empty when unset, so the caller picks
 *  its own fallback. */
export const selectBrandLogo = (config: AppConfig): { light: string; dark: string; alt: string } | null => {
  if (!config.brandLogoUrl) {
    return null
  }
  return {
    light: config.brandLogoUrl,
    dark: config.brandLogoDarkUrl || config.brandLogoUrl,
    alt: config.brandLogoAlt ?? '',
  }
}

/** Whether the UI offers adding custom agents. Absent config defaults to allowed. */
export const selectAllowCustomAgents = (config: AppConfig, localProviders = usesLocalProviders()): boolean =>
  localProviders || config.allowCustomAgents !== false

/**
 * Whether this deployment can offer any OAuth integration at all.
 *
 * Absent config reads as available on purpose: a client in standalone mode, or
 * talking to a server from before this field existed, should keep the behaviour it
 * had rather than silently lose a step. A deployment that genuinely offers none
 * says so explicitly by sending both false.
 */
export const selectHasOAuthProviders = (config: AppConfig): boolean =>
  config.oauthProviders === undefined ||
  config.oauthProviders.google !== false ||
  config.oauthProviders.microsoft !== false

/** Whether the server explicitly accepts debug transcript uploads. Absent
 * config is disabled because standalone mode has no backend recipient. */
export const selectDebugTranscriptsEnabled = (config: AppConfig): boolean => config.debugTranscriptsEnabled === true

/** Whether the deployment offers passkeys (sign-in and sync unlock). Absent config (offline/
 * standalone) is disabled — passkeys need the backend plugin to be registered. */
export const selectPasskeyEnabled = (config: AppConfig): boolean => config.passkeyEnabled === true
