/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Trans, useLingui } from '@lingui/react/macro'
import { Folder, FolderSearch } from 'lucide-react'

import { DetailPanelSurface } from '@/components/detail-panel'
import { IconTile } from '@/components/settings/icon-tile'
import {
  SettingsListBody,
  SettingsListPane,
  SettingsSelectableRow,
  settingsListBodyRowsClass,
} from '@/components/settings/settings-list'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { PageCreateAction } from '@/components/ui/page-create-action'
import { PageHeader } from '@/components/ui/page-header'
import { Switch } from '@/components/ui/switch'
import { useFormatters } from '@/i18n/use-formatters'
import { LivingRail } from '@/fork/ui/living-rail'
import { FolderCard } from './folder-card'
import { FolderForm } from './folder-form'
import { useFileSearchSettingsState } from './use-file-search-settings'

/**
 * Settings → File search. The folders the agent may search, each with its own
 * switch, exactly as the web-search providers sit in their own section.
 */
const FileSearchSettingsPage = () => {
  const { t } = useLingui()
  const formatters = useFormatters()
  const page = useFileSearchSettingsState()
  const selected = page.selected

  return (
    <div className="relative flex h-full">
      <div className="min-w-0 flex-1 overflow-hidden">
        <SettingsListPane className="gap-6 md:pb-12">
          {/* ⚠ The pass's line lives IN the header, not above the list. Standing on its
              own it appeared and vanished with the pass and pushed every row down and
              back — the list jumped under the hand that was reaching for a switch.
              Beside the title it occupies a place that is always there.

              One line for the whole pass: indexing walks every folder in a single
              process, so a line per folder would be a lie about what is running. */}
          <PageHeader title={t`File search`}>
            <div className="flex min-w-0 items-center gap-3">
              {/* ⚠⚠ Крутилку сменила рейка, и это не косметика: крутилка вертелась
                  ОДИНАКОВО и когда доля известна, и когда нет. Фактура линии теперь
                  говорит, есть ли мера — пунктир значит «идёт, меры нет», сплошная
                  значит «доля настоящая». ⚠ Поэтому при `running` без хода рейка
                  обязана быть: обход каталогов не докладывает ничего, пока не возьмёт
                  замок, и на сетевой шаре это минуты. */}
              {page.status.running && (
                <LivingRail
                  className="min-w-0"
                  label={<Trans>Indexing</Trans>}
                  progress={
                    page.status.progress?.total != null
                      ? { kind: 'measured', done: page.status.progress.done, total: page.status.progress.total }
                      : {
                          kind: 'unmeasured',
                          // ⚠ Счёт без знаменателя — честное значение, долей здесь не бывает.
                          // Тиков ещё не было вовсе — значения нет, один пунктир.
                          value:
                            page.status.progress === null
                              ? undefined
                              : formatters.compactNumber(page.status.progress.done),
                        }
                  }
                />
              )}
              {page.available && <PageCreateAction label={t`Add folder`} onClick={page.openCreate} />}
            </div>
          </PageHeader>
          {page.failure && <p className="text-[length:var(--font-size-sm)] text-destructive">{page.failure}</p>}
          <SettingsListBody className={settingsListBodyRowsClass}>
            {!page.available && (
              <EmptyState
                icon={FolderSearch}
                title={t`File search is only available in the desktop app`}
                description={t`Open Volt on your computer to let the agent search your own folders.`}
              />
            )}
            {page.available && page.folders.length === 0 && (
              <EmptyState
                icon={FolderSearch}
                title={t`No folders yet`}
                description={t`Add a folder and the agent can search the documents in it — no cloud, no uploads.`}
                action={
                  <Button onClick={page.openCreate}>
                    <Trans>Choose a folder</Trans>
                  </Button>
                }
              />
            )}
            {page.folders.map((folder) => (
              <SettingsSelectableRow
                key={folder.label}
                contextMenu={{ onRemove: () => void page.remove(folder.label) }}
                title={folder.name}
                subtitle={folder.path}
                ariaLabel={t`Open ${folder.name}`}
                isSelected={page.selected?.label === folder.label}
                isDimmed={!folder.enabled}
                onSelect={() => page.openCard(folder.label)}
                leading={
                  <IconTile>
                    <Folder className="size-5" aria-hidden="true" />
                  </IconTile>
                }
                trailing={
                  <Switch
                    checked={folder.enabled}
                    onCheckedChange={(enabled) => void page.setEnabled(folder.label, enabled)}
                    aria-label={folder.enabled ? t`Stop searching ${folder.name}` : t`Search ${folder.name}`}
                  />
                }
              />
            ))}
          </SettingsListBody>
        </SettingsListPane>
      </div>
      <DetailPanelSurface
        open={page.form !== null || selected !== null}
        onClose={page.form !== null ? page.closeForm : page.closeCard}
      >
        {page.form === 'create' && (
          <FolderForm
            mode="create"
            busy={page.busy}
            refusal={page.refusal}
            onSubmit={(values) => void page.submitCreate(values)}
            onClose={page.closeForm}
          />
        )}
        {page.form === 'rename' && selected && (
          <FolderForm
            mode="rename"
            initialName={selected.name}
            busy={page.busy}
            refusal={page.refusal}
            onSubmit={(values) => void page.submitRename(values)}
            onClose={page.closeForm}
          />
        )}
        {page.form === null && selected && (
          <FolderCard
            key={selected.label}
            folder={selected}
            onRename={page.openRename}
            onRemove={() => void page.remove(selected.label)}
            onClose={page.closeCard}
          />
        )}
      </DetailPanelSurface>
    </div>
  )
}

export default FileSearchSettingsPage
