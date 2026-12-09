/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

/**
 * Which relay the iroh client may use, or none at all.
 *
 * Two things change here against upstream, and the second is the point.
 *
 * **The address becomes a deployment setting rather than a build constant.**
 * Upstream reads `VITE_IROH_RELAY_URL`, baked at compile time, so one web image
 * cannot serve two installations. The deployment declares it instead, and the
 * build-time value survives only for development.
 *
 * ⚠⚠ **An absent address means iroh is OFF — it does not mean "use the public
 * n0 relays".** That old default is the hole this closes: inside a closed
 * perimeter it reached the open internet silently, and silence of that kind
 * reads as slowness rather than as something misconfigured. Nothing declared,
 * nothing dialled.
 */

export type RelayInputs = {
  /** What the deployment declared, usually from `/config`. */
  declared?: string
  /** `VITE_IROH_RELAY_URL`; honoured only while developing. */
  buildTime?: string
  isDev?: boolean
  /** The backend this client is pointed at; empty in local mode. */
  backendUrl: string
}

const cleartextFree = (protocol: string): boolean => protocol === 'wss:' || protocol === 'https:'

/**
 * Resolve the relay address, or `undefined` when iroh must stay off.
 *
 * ⚠ A declared address is a place this app will open a socket to, so it is
 * pinned to the backend's own host and port. That keeps the relay from becoming
 * a second trust boundary: a mistyped or tampered configuration cannot point
 * the client at somebody else's machine, and the operator has one address to
 * reason about rather than two.
 *
 * @param inputs Everything the decision needs; kept as arguments so the rule is
 *   testable without a store, a build or a running deployment.
 */
export const resolveRelayUrl = ({ declared, buildTime, isDev = false, backendUrl }: RelayInputs): string | undefined => {
  const fromDeployment = declared?.trim()
  if (!fromDeployment) {
    // ⚠ The build-time value is NOT pinned to the backend's host, and the
    // asymmetry is deliberate: it is baked by whoever runs the build, reaches
    // nobody else, and in development the relay sits on localhost while the
    // backend does not. Pinning it would add no safety and remove its only use.
    // The declared address is the untrusted one, and that is what gets pinned.
    return isDev ? buildTime?.trim() || undefined : undefined
  }
  const candidate = fromDeployment
  if (!backendUrl.trim()) {
    return undefined
  }
  let relay: URL
  let backend: URL
  try {
    relay = new URL(candidate)
    backend = new URL(backendUrl)
  } catch {
    // Not an address. Refusing is the whole answer — guessing at a repair here
    // would put the client on a host nobody chose.
    return undefined
  }
  if (!cleartextFree(relay.protocol)) {
    return undefined
  }
  // `host` carries the port, which is what makes this a real comparison:
  // the same name on another port is another service.
  return relay.host === backend.host ? candidate : undefined
}
