/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import '@/testing-library'
import { render, screen } from '@testing-library/react'
import { expect, it } from 'bun:test'
import { AppWindow } from 'lucide-react'
import { MiniAppFrame } from './mini-app-frame'

it('explains how operators can update a guest that cannot identify its document', () => {
  render(
    <MiniAppFrame
      app={{
        id: 'old',
        name: 'Old app',
        description: '',
        url: 'https://app.example',
        origin: 'https://app.example',
        icon: AppWindow,
      }}
      frameRef={{ current: null }}
      status="unsupported"
      onFrameLoad={() => {}}
      onRetry={() => {}}
    />,
  )
  expect(
    screen.getByText('This mini app uses an outdated SDK. Ask its maintainer to update the SDK and redeploy it.'),
  ).toBeVisible()
})

it('frames the guest credentiallessly, so cross-origin isolation does not refuse it', () => {
  const { container } = render(
    <MiniAppFrame
      app={{
        id: 'docs',
        name: 'Docs',
        description: '',
        url: 'https://docs.example',
        origin: 'https://docs.example',
        icon: AppWindow,
      }}
      frameRef={{ current: null }}
      status="ready"
      onFrameLoad={() => {}}
      onRetry={() => {}}
    />,
  )
  // Without it the frame is blocked before it loads, and the only symptom is an
  // app that never completes the handshake.
  expect(container.querySelector('iframe')).toHaveAttribute('credentialless')
})

it("lets a guest's popup out of the sandbox, so printing reaches a PDF viewer", () => {
  // The symptom is three frames away from this component: the document editor hands a
  // rendered PDF to window.open, the popup inherits the sandbox, a sandboxed document gets
  // no PDF viewer, and the tab dies as ERR_BLOCKED_BY_CLIENT with no request made. Nothing
  // else in this suite opens a window, so the attribute is pinned here.
  const { container } = render(
    <MiniAppFrame
      app={{
        id: 'editor',
        name: 'Document editor',
        description: '',
        url: 'https://localhost:3443',
        origin: 'https://localhost:3443',
        icon: AppWindow,
      }}
      frameRef={{ current: null }}
      status="ready"
      onFrameLoad={() => {}}
      onRetry={() => {}}
    />,
  )

  const sandbox = container.querySelector('iframe')?.getAttribute('sandbox') ?? ''
  expect(sandbox.split(' ')).toContain('allow-popups-to-escape-sandbox')
  // The grant is about the OPENED window; the frame itself gains nothing new.
  expect(sandbox.split(' ')).toContain('allow-popups')
})

it('grants the frame unload, and nothing else', () => {
  const { container } = render(
    <MiniAppFrame
      app={{
        id: 'docs',
        name: 'Документы',
        description: '',
        url: 'https://docs.example',
        origin: 'https://docs.example',
        icon: AppWindow,
      }}
      frameRef={{ current: null }}
      status="ready"
      onFrameLoad={() => {}}
      onRetry={() => {}}
    />,
  )
  // Пустой список лишает кадр обработчика закрытия, а с ним — предупреждения
  // «есть несохранённые изменения». Редактор документов его ставит.
  // Всё прочее остаётся запрещённым: это проверяется тем же утверждением.
  expect(container.querySelector('iframe')?.getAttribute('allow')).toBe('unload')
})
