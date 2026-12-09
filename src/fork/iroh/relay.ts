/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

/**
 * What peer-to-peer transport this deployment may use, in one answer.
 *
 * Three answers, and the middle one is why this file exists at all:
 *
 * - **nothing** — iroh is off. ⚠⚠ Absent does NOT mean "use the public n0
 *   relays". That old default is the hole this closes: inside a closed
 *   perimeter it reached the open internet silently, and silence of that kind
 *   reads as slowness rather than as misconfiguration.
 * - **{@link publicNetwork}** — the public n0 network, named rather than
 *   addressed: n0's relays plus n0's directory, which is upstream's
 *   out-of-the-box behaviour, now asked for by name instead of inherited.
 * - **an address** — that relay, and no directory. Nothing is published to n0
 *   and nothing is resolved there, so a bare NodeId stops dialling and a ticket
 *   (which carries the relay URL itself) keeps working.
 *
 * One setting rather than two, because a second knob would permit exactly the
 * combinations that are wrong: a self-hosted relay plus the n0 directory
 * publishes an internal address to a public server every five minutes, and n0's
 * relays without its directory buys nothing — accepting n0's relays is already
 * accepting n0.
 *
 * **Two channels, same three answers.** A server build is told at runtime
 * through `/config`, so one web image serves many installations. Local mode has
 * no `/config` at all, so the baked `VITE_IROH_RELAY_URL` IS the declaration
 * there — exactly as the backend address already is for that build.
 */

export type RelayInputs = {
  /** What the deployment declared, usually from `/config`. */
  declared?: string
  /** `VITE_IROH_RELAY_URL`, baked at build time. The declaration in local mode. */
  buildTime?: string
  isDev?: boolean
  /** The backend this client is pointed at; empty in local mode. */
  backendUrl: string
}

/**
 * The one value that asks for the public n0 network — relays and directory both.
 *
 * A keyword rather than an address, and that is load-bearing: it skips the host
 * pinning below by construction, because there is no host in it to point
 * anywhere. Every real URL stays pinned.
 */
export const publicNetwork = 'n0'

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
export const resolveRelayUrl = ({
  declared,
  buildTime,
  isDev = false,
  backendUrl,
}: RelayInputs): string | undefined => {
  const fromDeployment = declared?.trim()
  if (!fromDeployment) {
    // ⚠ The build-time value is NOT pinned to the backend's host, and the
    // asymmetry is deliberate: it is baked by whoever runs the build, reaches
    // nobody else, and in development the relay sits on localhost while the
    // backend does not. Pinning it would add no safety and remove its only use.
    // The declared address is the untrusted one, and that is what gets pinned.
    //
    // ⚠⚠ It counts in local mode too, not only in development. There is no
    // `/config` there, so nothing can ever be declared — which left a released
    // autonomous build with iroh off unconditionally and no setting that could
    // turn it on. A server build is different: its deployment answered, and
    // "it said nothing" is an answer a baked constant must not override.
    const bakedCounts = isDev || !backendUrl.trim()
    return bakedCounts ? buildTime?.trim() || undefined : undefined
  }
  const candidate = fromDeployment
  if (candidate === publicNetwork) {
    return candidate
  }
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

/**
 * Can a bare NodeId be dialled, or only a ticket?
 *
 * ⚠⚠ Only the n0 directory can turn a bare NodeId into an address. Point the
 * client at a self-hosted relay and that lookup is gone — a ticket still dials,
 * because it carries the relay URL itself, but a bare identifier has nowhere to
 * resolve. The bridge hands the operator both identifiers, so the one that
 * stopped working must be refused in words rather than left to time out.
 *
 * @param relay The resolved answer from {@link resolveRelayUrl}.
 */
export const dialsBareNodeId = (relay: string | undefined): boolean => relay === publicNetwork
