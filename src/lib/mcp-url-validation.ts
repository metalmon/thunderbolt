/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { isIrohTarget } from '@/lib/iroh-target'
import { irohRelayUrl, isIrohEnabled } from '@/acp/iroh/iroh-transport'
import { bareNodeIdRefusal } from '@/fork/iroh/dialable'

/**
 * Result of validating an MCP server URL. `reason` explains why an invalid URL
 * was rejected so the UI can surface actionable guidance.
 */
export type McpUrlValidation = { ok: true } | { ok: false; reason: MessageDescriptor }

const httpsRequiredReason = msg`Use https:// (http is only allowed for localhost or a local network)`

/** Something that was meant to be a URL and is not one. */
export const malformedUrlReason = msg`Enter a valid URL`

/* Fork: a bridge hands the operator several strings and only one of them belongs
 * in this field. The 1C connector issues an agent ticket (iroh's own base32) AND
 * a pairing code (base64url of a JSON block); the pairing code is the one that
 * gets pasted here, and answering it with "Enter a valid URL" sends the operator
 * to check an address they never typed. */
export const notAnAddressReason = msg`This is not an address, and not a bridge ticket. Paste the server's http(s) address, or the ticket the bridge issues for agents.`

/** Parses a dotted-quad IPv4 string into its four octets, or null if malformed. */
const parseIpv4Octets = (host: string): [number, number, number, number] | null => {
  const parts = host.split('.')
  if (parts.length !== 4) {
    return null
  }
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN))
  if (octets.some((octet) => Number.isNaN(octet) || octet > 255)) {
    return null
  }
  return octets as [number, number, number, number]
}

/** True for the IPv4 loopback range 127.0.0.0/8. */
const isLoopbackIpv4 = (host: string): boolean => {
  const octets = parseIpv4Octets(host)
  return octets !== null && octets[0] === 127
}

/** True for loopback (127.0.0.0/8) or RFC-1918 private ranges (10/8, 172.16/12, 192.168/16). */
const isPrivateIpv4 = (host: string): boolean => {
  const octets = parseIpv4Octets(host)
  if (!octets) {
    return false
  }
  const [a, b] = octets
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

/** True for IPv6 loopback (::1) or unique-local addresses (fc00::/7, i.e. fc00–fdff). */
const isPrivateIpv6 = (host: string): boolean => {
  const normalized = host.toLowerCase()
  if (normalized === '::1') {
    return true
  }
  const firstHextet = normalized.split(':')[0]
  return /^f[cd][0-9a-f]{0,2}$/.test(firstHextet)
}

/**
 * True for hostnames the browser treats as loopback — the only cross-origin
 * `http://` targets an `https://` page can fetch without hitting mixed-content
 * blocking. Matches `localhost`, `*.localhost` (RFC 6761), the entire IPv4
 * loopback range 127.0.0.0/8, and IPv6 `::1`. Uses `parseIpv4Octets` so real
 * DNS names starting with numeric-looking labels (e.g. `127.0.0.1.evil.com`)
 * are NOT matched — each octet must be a numeric 0–255. Callers hand it a
 * hostname (no scheme, no brackets on IPv6 required — both `::1` and `[::1]`
 * work).
 */
export const isLoopbackHost = (rawHost: string): boolean => {
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost
  const lower = host.toLowerCase()
  if (lower === 'localhost' || lower.endsWith('.localhost')) {
    return true
  }
  if (host.includes(':')) {
    return lower === '::1'
  }
  return isLoopbackIpv4(host)
}

/** True for localhost, *.localhost, loopback/private IPv4, or loopback/ULA IPv6. */
const isLocalOrPrivateHost = (rawHost: string): boolean => {
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost
  const lower = host.toLowerCase()
  if (lower === 'localhost' || lower.endsWith('.localhost')) {
    return true
  }
  return host.includes(':') ? isPrivateIpv6(host) : isPrivateIpv4(host)
}

/**
 * Validates a URL entered for an MCP server connection.
 *
 * Only http/https are allowed. A public host must use https; plain http is
 * permitted only for loopback (localhost, *.localhost, 127.0.0.0/8, ::1) or
 * private LAN addresses (RFC-1918 10/8, 172.16/12, 192.168/16; IPv6 ULA fc00::/7).
 */
/**
 * A single long token with nothing URL-shaped in it — the shape every bridge
 * code shares, whatever its alphabet. Deliberately not a format check: the point
 * is only to tell "you pasted a code" apart from "you mistyped an address", and
 * a format check would have to know every bridge's encoding to do it.
 */
const looksLikeAnOpaqueCode = (value: string): boolean =>
  value.length >= 32 && !/[\s/:?#]/.test(value)

export const validateMcpServerUrl = (url: string): McpUrlValidation => {
  // Fork: an iroh ticket is not a URL and must not be judged as one — and when
  // the deployment declares no relay, the honest answer is that bridge
  // connections are off, not that the ticket is malformed.
  if (isIrohTarget(url.trim())) {
    if (!isIrohEnabled()) {
      return { ok: false, reason: msg`Peer-to-peer connections are off: this deployment declares no relay.` }
    }
    // Fork: a bare identifier needs n0's directory, which our own relay does not
    // use — refusing it here beats letting the dial hang until it times out.
    const bare = bareNodeIdRefusal(url, irohRelayUrl())
    return bare ? { ok: false, reason: bare } : { ok: true }
  }
  const parsed = URL.canParse(url) ? new URL(url) : null
  if (!parsed) {
    return { ok: false, reason: looksLikeAnOpaqueCode(url) ? notAnAddressReason : malformedUrlReason }
  }
  if (parsed.protocol === 'https:') {
    return { ok: true }
  }
  if (parsed.protocol !== 'http:') {
    return { ok: false, reason: msg`Use an http:// or https:// URL` }
  }
  if (isLocalOrPrivateHost(parsed.hostname)) {
    return { ok: true }
  }
  return { ok: false, reason: httpsRequiredReason }
}
