/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

/**
 * Можно ли отдать этот адрес системному браузеру.
 *
 * Кадр мини-аппа живёт в песочнице, и это закрывает вендорскому редактору
 * первый путь печати: вложенный документ PDF становится кросс-origin, и
 * `contentWindow.print()` до вызова не доходит. Остаётся второй путь —
 * `window.open`, — а он в вебвью приложения не работает, пока запрос нового
 * окна никто не обрабатывает. Обработчик такой запрос отвергает всегда и
 * передаёт адрес сюда: открыть его должен системный браузер, где есть
 * настоящий просмотрщик PDF и выбор принтера.
 *
 * ⚠ Проверка обязательна, а не вежлива. Без неё вложенный кадр получает право
 * открыть в браузере пользователя что угодно — дыра крупнее той, что мы
 * закрываем. Поэтому наружу уходит только адрес, чьё происхождение совпадает
 * с происхождением мини-аппа из реестра.
 *
 * Сравниваются именно происхождения, разобранные `URL`, а не строки: подставное
 * `https://наш.узел:3443@чужой/` строкой начинается как свой, а по разбору
 * ведёт на `чужой`.
 *
 * @param target - адрес, который просит открыть кадр
 * @param appUrls - адреса мини-аппов, как их отдал сервер (`GET /mini-apps`)
 */
export const isMiniAppOrigin = (target: string, appUrls: string[]): boolean => {
  const origin = parseOrigin(target)
  if (!origin) {
    return false
  }
  return appUrls.some((app) => parseOrigin(app) === origin)
}

/** Происхождение адреса, если он разбирается и ведёт по http(s); иначе null. */
const parseOrigin = (value: string): string | null => {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null
  } catch {
    return null
  }
}
