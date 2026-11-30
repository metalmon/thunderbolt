/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { fetch } from 'bun'
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { exaRelayEndpoints } from '../../shared/exa-relay'
import { docker, startNginx } from './nginx-container'

/**
 * Fork: a fixed path inside the repository, not a fresh temp directory per run.
 *
 * Docker Desktop on Windows asks the user to confirm each new host path it is told to
 * bind-mount, and `mkdtempSync` hands it a path it has never seen on every single run.
 * `docker run` then blocks on that dialog with nothing on stdout or stderr until the
 * hook times out, which reads as a defect in the nginx configuration under test. The
 * repository is already a shared path — the template and snippet mounts below have
 * always used `import.meta.dir` — so reusing it costs one confirmation, ever.
 *
 * Emptied and refilled per run, so the fixture is no less fresh than before.
 */
const fixtureDir = join(import.meta.dir, '.nginx-fixture')
const containerName = `thunderbolt-nginx-test-${process.pid}`
let origin: string

/**
 * Fork: whether a Docker daemon is actually reachable.
 *
 * These cases run a real nginx container. Without a daemon every one of them fails on
 * the same connection error, which reads like a defect in the configuration under test
 * rather than a missing service on the machine — and that noise is what made the whole
 * suite's result arguable. Measured, not assumed: the probe asks the daemon.
 */
const hasDocker =
  Bun.spawnSync(['docker', 'version', '--format', '{{.Server.Version}}'], { stdout: 'pipe', stderr: 'pipe' })
    .exitCode === 0

test('has the Docker daemon that CI requires', () => {
  expect({ ci: Boolean(process.env.CI), hasDocker }).not.toEqual({ ci: true, hasDocker: false })
})

beforeAll(async () => {
  if (!hasDocker) {
    return
  }
  rmSync(fixtureDir, { recursive: true, force: true })
  mkdirSync(join(fixtureDir, 'assets'), { recursive: true })
  // nginx runs as a different UID on Linux, and a fresh directory is owner-only.
  chmodSync(fixtureDir, 0o755)
  writeFileSync(join(fixtureDir, 'index.html'), '<!doctype html><title>Current build</title>')
  writeFileSync(join(fixtureDir, 'assets', 'entry-current.js'), 'console.log("current")')
  writeFileSync(join(fixtureDir, 'assets', 'entry-current.js.map'), '{}')
  origin = await startNginx(containerName, [
    '--env',
    'THUNDERBOLT_BACKEND_HOST=127.0.0.1',
    '--env',
    'THUNDERBOLT_BACKEND_PORT=9',
    '--volume',
    `${fixtureDir}:/usr/share/nginx/html:ro`,
    '--volume',
    `${import.meta.dir}/nginx.conf.template:/etc/nginx/templates/default.conf.template:ro`,
    '--volume',
    `${import.meta.dir}/security-headers.conf:/etc/nginx/snippets/security-headers.conf:ro`,
  ])
}, 30_000)

afterAll(() => {
  if (!hasDocker) {
    return
  }
  try {
    docker('rm', '--force', containerName)
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true })
  }
})

describe.skipIf(!hasDocker)('deployed frontend caching', () => {
  test('a missing chunk is a non-cacheable 404, then becomes available', async () => {
    const response = await fetch(`${origin}/assets/entry-next.js`)
    expect(response.status).toBe(404)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('cross-origin-embedder-policy')).toBe('credentialless')
    expect(await response.text()).not.toContain('Current build')

    writeFileSync(join(fixtureDir, 'assets', 'entry-next.js'), 'console.log("next")')
    const available = await fetch(`${origin}/assets/entry-next.js`)
    expect(available.status).toBe(200)
    expect(available.headers.get('cache-control')).toContain('immutable')
  })

  test('successful hashed assets and conditional responses retain long caching', async () => {
    const response = await fetch(`${origin}/assets/entry-current.js`)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('max-age=31536000')
    expect(response.headers.get('cache-control')).toContain('immutable')
    const etag = response.headers.get('etag')
    expect(etag).not.toBeNull()
    const cached = await fetch(`${origin}/assets/entry-current.js`, {
      headers: { 'If-None-Match': etag! },
    })
    expect(cached.status).toBe(304)
    expect(cached.headers.get('cache-control')).toContain('immutable')
  })

  test.each(['/', '/index.html', '/chats/new'])('revalidates the app shell at %s', async (path) => {
    const response = await fetch(`${origin}${path}`)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-cache')
    expect(response.headers.get('cross-origin-opener-policy')).toBe('same-origin')
    expect(await response.text()).toContain('Current build')
  })

  test('source maps remain blocked even when present on disk', async () => {
    const response = await fetch(`${origin}/assets/entry-current.js.map`)
    expect(response.status).toBe(404)
  })
})

describe.skipIf(!hasDocker)('encrypted search relay', () => {
  test('uses the container DNS resolver rather than Docker-specific loopback DNS', () => {
    const config = docker('exec', containerName, 'cat', '/etc/nginx/conf.d/default.conf')
    expect(config).toContain('resolver 192.0.2.53 valid=60s;')
    expect(config).toContain('resolver 192.0.2.53 valid=10s;')
    expect(config).not.toContain('127.0.0.11')
    expect(config).not.toContain('${NGINX_LOCAL_RESOLVERS}')
  })

  test('blocks unsupported methods, missing credentials and plaintext requests', async () => {
    const url = `${origin}/_tinfoil/search`
    expect((await fetch(url, { method: 'PUT' })).status).toBe(405)
    expect((await fetch(url, { method: 'POST' })).status).toBe(401)
    expect((await fetch(url, { method: 'POST', headers: { authorization: 'Bearer fake' }, body: '{}' })).status).toBe(
      400,
    )
    expect(
      (
        await fetch(url, {
          method: 'POST',
          headers: { authorization: 'Bearer fake', 'sec-fetch-site': 'cross-site' },
          body: '{}',
        })
      ).status,
    ).toBe(403)
  })
})

describe.skipIf(!hasDocker)('Exa browser relay', () => {
  test('only maps the same fixed endpoints as the client and development relay', () => {
    const config = docker('exec', containerName, 'cat', '/etc/nginx/conf.d/default.conf')
    for (const [path, endpoint] of Object.entries(exaRelayEndpoints)) {
      expect(config).toContain(`${path} ${endpoint.url};`)
    }
    expect(config).toContain('proxy_ssl_verify on;')
    expect(config).toContain('proxy_pass_request_headers off;')
  })
  test('rejects unknown paths, wrong methods and cross-site callers before contacting Exa', async () => {
    expect((await fetch(`${origin}/_exa/unknown`)).status).toBe(404)
    expect((await fetch(`${origin}/_exa/register`)).status).toBe(405)
    expect(
      (await fetch(`${origin}/_exa/token`, { method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } })).status,
    ).toBe(403)
  })
})
