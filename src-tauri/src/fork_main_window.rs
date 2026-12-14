/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! Fork: главное окно создаётся здесь, а не самим Tauri по описанию.
//!
//! Единственная причина — перехват запроса нового окна. Редактор в мини-аппе
//! «Документы» печатает так: кладёт готовый PDF в скрытый кадр и зовёт у него
//! `print()`, а при исключении уходит в `window.open`. Первый путь закрыт по
//! устройству браузера (кадр мини-аппа в песочнице, вложенный документ PDF
//! становится кросс-origin), второй глушим мы: обработчика запроса нового окна
//! у приложения нет, и `window.open` возвращает пустоту. Замерено в консоли
//! клиента на постороннем адресе — пустоту возвращает любой, не только адрес
//! панели.
//!
//! Повесить такой обработчик Tauri разрешает ТОЛЬКО строителю окна, поэтому
//! окно приходится создавать своим кодом: в `tauri.conf.json` оно помечено как
//! не создаваемое самим Tauri.
//!
//! ⚠ Решение, куда пускать адрес, принимается НЕ здесь. Реестр мини-аппов
//! приезжает с сервера (`GET /mini-apps`), собранному заранее Rust он неизвестен
//! в принципе. Поэтому обработчик отказывает ВСЕГДА — окно внутри приложения не
//! создаётся ни при каком адресе — и передаёт адрес наверх событием. Сторона
//! TypeScript сверяет его происхождение с реестром и, если оно своё, открывает
//! системным браузером. Заводить здесь список и канал его пополнения значило бы
//! дать захваченной странице ровно ту возможность, которую мы закрываем.

use tauri::webview::{NewWindowFeatures, NewWindowResponse};
use tauri::{AppHandle, Emitter, Runtime, WebviewWindowBuilder};

/// Адрес, который кадр просил открыть новым окном. Полезная нагрузка — строка.
pub const OPEN_EXTERNAL_EVENT: &str = "fork-mini-app-open-external";

/// Создать главное окно по описанию из `tauri.conf.json`, добавив обработчик.
pub fn create<R: Runtime>(app: &AppHandle<R>) -> Result<(), Box<dyn std::error::Error>> {
    // Клонируем описание: строитель занимает `app` на время сборки, а ссылка на
    // настройку жила бы ровно столько же.
    let config = app
        .config()
        .app
        .windows
        .first()
        .cloned()
        .ok_or("в tauri.conf.json не объявлено ни одного окна")?;

    let handle = app.clone();
    WebviewWindowBuilder::from_config(app, &config)?
        .on_new_window(move |url, _features: NewWindowFeatures| {
            // Отказ безусловен; дальше решает сторона TypeScript.
            let _ = handle.emit(OPEN_EXTERNAL_EVENT, url.to_string());
            NewWindowResponse::Deny
        })
        .build()?;

    Ok(())
}
