/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, expect, it, mock } from 'bun:test'
import { useConfigStore } from '@/api/config-store'
import { resolveThreadModel, type ThreadModelReads } from './selected-model'

// No `mock.module`. It is process-wide in bun and never undone, so stubbing the
// `@/dal` barrel down to the two exports this module uses broke the sibling test
// files whenever the directory was run as a whole — and it hid the real problem
// behind "Export named 'getDefaultModelForThread' not found", which names the one
// export that WAS provided. The reads are injected instead.
const getDefaultModelForThread = mock(
  async (_db?: unknown, _threadId?: string, _preferredId?: string) => ({ id: 'm1' }) as never,
)
const getSelectedModel = mock(async (_db?: unknown, _preferredId?: string) => ({ id: 'selected' }) as never)
const reads = { getDefaultModelForThread, getSelectedModel } as unknown as ThreadModelReads

const db = {} as never

beforeEach(() => {
  getDefaultModelForThread.mockClear()
  getSelectedModel.mockClear()
})

describe('resolveThreadModel', () => {
  it('returns the model when the installation has one', async () => {
    getDefaultModelForThread.mockResolvedValue({ id: 'm1' } as never)
    expect(await resolveThreadModel(db, 't1', reads)).toEqual({ id: 'm1' } as never)
  })

  // The fork ships an empty catalog on purpose, and upstream's DAL throws rather
  // than returning nothing — so this is the normal state here, not an error.
  it('returns null for an empty catalog instead of throwing', async () => {
    getDefaultModelForThread.mockRejectedValue(new Error('No system model found'))
    expect(await resolveThreadModel(db, 't1', reads)).toBeNull()
  })

  it('still throws on any other failure — a broken database is not an empty catalog', async () => {
    getDefaultModelForThread.mockRejectedValue(new Error('database is locked'))
    await expect(resolveThreadModel(db, 't1', reads)).rejects.toThrow('database is locked')
  })

  // A null thread is a chat that does not exist yet: it resolves through the
  // selected model, not through a thread's default. This is the branch the
  // 0.1.148 sync introduced, and it had no coverage.
  it('resolves a null thread through the selected model', async () => {
    getSelectedModel.mockResolvedValue({ id: 'selected' } as never)
    expect(await resolveThreadModel(db, null, reads)).toEqual({ id: 'selected' } as never)
    expect(getDefaultModelForThread).not.toHaveBeenCalled()
  })

  it('returns null for an empty catalog on the null-thread path too', async () => {
    getSelectedModel.mockRejectedValue(new Error('No system model found'))
    expect(await resolveThreadModel(db, null, reads)).toBeNull()
  })
})

describe('the deployment preference', () => {
  /*
   * `/config` names the deployment's default model. Nothing read it before, so the
   * pick fell through to alphabetical order and a two-model deployment handed every
   * new user the weaker one. The seam carries the name down; it does not decide
   * anything itself.
   */
  /* ⚠ `beforeEach` clears CALLS, not implementations, and earlier cases leave these
   * mocks rejecting. Each case below states what it wants the reads to do. */
  const ready = () => {
    getDefaultModelForThread.mockResolvedValue({ id: 'm1' } as never)
    getSelectedModel.mockResolvedValue({ id: 'selected' } as never)
  }

  const publish = (defaultModelId: string | undefined) =>
    useConfigStore.setState({
      config: defaultModelId
        ? ({ defaults: { models: { defaultModelId, version: 1, data: [] } } } as never)
        : ({} as never),
    })

  it('passes the published preference down for a new chat', async () => {
    ready()
    publish('strong')

    await resolveThreadModel(db, null, reads)

    expect(getSelectedModel).toHaveBeenCalledWith(db, 'strong')
  })

  it('passes nothing when the deployment published none', async () => {
    ready()
    publish(undefined)

    await resolveThreadModel(db, null, reads)

    expect(getSelectedModel).toHaveBeenCalledWith(db, undefined)
  })

  /* An existing thread keeps the model it recorded — the preference reaches only the
   * fallback inside the DAL, for a thread whose own model is gone. The seam therefore
   * carries the name down this path too; it is the DAL that decides it changes nothing
   * while the thread still has a model of its own. */
  it('carries the preference down for an existing thread as well', async () => {
    ready()
    publish('strong')

    await resolveThreadModel(db, 't1', reads)

    expect(getSelectedModel).not.toHaveBeenCalled()
    expect(getDefaultModelForThread).toHaveBeenCalledWith(db, 't1', 'strong')
  })
})
