/* Copyright (c) 2026 Okta Plus. All rights reserved.
 * Fork-owned module. Not part of the upstream MPL-2.0 work. */

/**
 * Вышел — открывается ничейный слот, а не слот владельца.
 *
 * ⚠⚠ Тест ведёт НАСТОЯЩИЙ `openLocalData`, а не предикат. Обе отказные находки
 * ревью жили именно здесь, между верным решением и его исполнением: метку никто
 * не снимал (цикл перезагрузок), и смена активного слота шла мимо передачи
 * настроек учётной записи (ключи утекали к следующему и терялись у владельца).
 * Предикатный тест пропустил бы оба.
 *
 * Спека: `docs/superpowers/specs/2026-12-22-leaving-an-unreachable-organization-design.md`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'

import { bindLocalData, getLocalDataStatus, openLocalData, resetLocalDataOwnerForTests } from '@/lib/local-data-owner'
import { readLocalDataRecord as record } from '@/test-utils/local-data'
import { defaultVoiceProvider, useLocalSettingsStore } from '@/stores/local-settings-store'
import { forgetSignedOutHere, rememberSignedOutHere, signedOutHere } from './signed-out-on-this-device'

const owner = 'user-a'
/** Голосовые настройки — то, что слот несёт ВНЕ своей базы, и в них ключ. */
const ownerVoice = { ...defaultVoiceProvider, geminiApiKey: 'ключ-владельца' }

const activeSlotOf = (state = record()) => state.slots[state.active]

/**
 * Загрузка приложения: слот открывается заново из того, что лежит в хранилище.
 *
 * ⚠ Именно `resetLocalDataOwnerForTests`, а не `closeTestLocalData`: второй ещё и
 * СТИРАЕТ запись о слотах, то есть изображал бы не перезагрузку, а переустановку.
 */
const boot = async () => {
  resetLocalDataOwnerForTests()
  await openLocalData()
}

beforeEach(() => {
  localStorage.clear()
  forgetSignedOutHere()
  useLocalSettingsStore.setState({ voiceProvider: defaultVoiceProvider })
})

afterEach(() => {
  resetLocalDataOwnerForTests()
  localStorage.clear()
})

/** Устройство, на котором владелец поработал и вышел. */
const signedInThenOut = async () => {
  await openLocalData()
  bindLocalData(owner)
  useLocalSettingsStore.setState({ voiceProvider: ownerVoice })
  rememberSignedOutHere()
}

describe('загрузка после выхода', () => {
  it('открывает ничейный слот, а не слот владельца', async () => {
    await signedInThenOut()
    const ownerSlot = record().active

    await boot()

    expect(record().active).not.toBe(ownerSlot)
    expect(activeSlotOf().owner).toBeUndefined()
    // Ничейный слот и так `ready` — второго пути к этому состоянию не заводится.
    expect(getLocalDataStatus()).toBe('ready')
  })

  it('⚠ слот владельца остаётся записью: без этого возвращаться было бы некуда', async () => {
    await signedInThenOut()
    const ownerSlot = record().active

    await boot()

    expect(record().slots[ownerSlot]?.owner).toBe(owner)
  })

  it('⚠⚠ настройки владельца уходят с ним, а не остаются живыми у следующего', async () => {
    // Первый отказ ревью. Их передаёт только `finishSwitch`, и смена активного
    // слота на загрузке шла мимо него: ключ `voiceProvider` оставался живым для
    // того, кто сядет за машину.
    await signedInThenOut()
    const ownerSlot = record().active

    await boot()

    // ⚠ Сравнение с умолчанием целиком, а не по полю: в умолчании `geminiApiKey`
    // это пустая строка, а не `undefined`, и проверка по полю молча прошла бы на
    // любом непустом ключе.
    expect(useLocalSettingsStore.getState().voiceProvider).toEqual(defaultVoiceProvider)
    expect(record().slots[ownerSlot]?.settings?.voiceProvider?.geminiApiKey).toBe('ключ-владельца')
  })

  it('⚠⚠ и возвращаются владельцу при следующем входе', async () => {
    // Вторая половина того же отказа: без стажировки при возврате отдали бы
    // умолчания, то есть ключ был бы ПОТЕРЯН, а не только утёк.
    await signedInThenOut()
    const ownerSlot = record().active
    await boot()

    const state = record()
    expect(state.slots[ownerSlot]?.settings?.voiceProvider).toEqual(ownerVoice)
  })

  it('⚠⚠ метку снимает тот же проход — иначе цикл перезагрузок', async () => {
    // Второй отказ ревью. Метка переживает перезагрузку, переписанный активный
    // слот тоже; если её не снять, следующая загрузка уведёт человека с его же
    // слота сразу после входа, и так без конца.
    await signedInThenOut()

    await boot()

    expect(signedOutHere()).toBe(false)
  })

  it('повторный выход переиспользует ничейный слот, а не плодит новые', async () => {
    await signedInThenOut()
    await boot()
    const free = record().active

    rememberSignedOutHere()
    await boot()

    expect(record().active).toBe(free)
    expect(Object.keys(record().slots)).toHaveLength(2)
  })
})

describe('когда правило молчать обязано', () => {
  it('не выходили — слот владельца открывается как прежде', async () => {
    await openLocalData()
    bindLocalData(owner)
    const ownerSlot = record().active

    await boot()

    expect(record().active).toBe(ownerSlot)
    // Сессии нет, значит ожидание сервера — ровно то, чего хочет апстрим.
    expect(getLocalDataStatus()).toBe('unbound')
  })

  it('свежая автономная установка не заводит второго слота', async () => {
    // Её слот ничейный ПО ОПРЕДЕЛЕНИЮ, и метка ничего не меняет.
    await openLocalData()
    const only = record().active
    rememberSignedOutHere()

    await boot()

    expect(record().active).toBe(only)
    expect(Object.keys(record().slots)).toHaveLength(1)
  })
})
