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

#[cfg(test)]
mod tests {
    /// Сторож на пересборку `master`.
    ///
    /// Окно создаётся отсюда, но ВЫЗОВ живёт в `lib.rs`, который правят сразу
    /// несколько ветвей форка — и столкновение на этом месте приходится
    /// разрешать при каждой сборке. Соседний тест
    /// `the_app_is_built_with_exactly_one_setup_closure` ловит лишнюю
    /// установку, но не ловит ПОТЕРЮ этой строки: приложение соберётся, окно
    /// появится, и молча вернётся «нажал печать — тишина».
    ///
    /// ⚠ Держится только на СОБРАННОМ `master`: вызов приходит с `fork/hooks`,
    /// и на этой ветви в одиночку теста нечему удовлетворить. Это то же
    /// «ветвь не собирается сама по себе», что и у остального форка.
    #[test]
    fn the_app_builds_its_main_window_through_this_module() {
        let source = include_str!("lib.rs");
        assert!(
            source.contains("fork_main_window::create("),
            "сборка потеряла создание окна: запрос нового окна перехватывать будет некому",
        );
    }

    /// Ни один конфиг не имеет права создавать окно сам.
    ///
    /// Окно строит `create()` выше, поэтому в описании окна обязан стоять
    /// `"create": false`. Апстрим 24.11.2026 завёл ПЛАТФОРМЕННЫЕ конфиги
    /// (`tauri.linux.conf.json`, `tauri.macos.conf.json`), а Tauri подмешивает их
    /// поверх базового и массив `windows` ЗАМЕНЯЕТ целиком — вместе с нашим
    /// `create: false`. На Linux и macOS окно начинало создаваться дважды:
    /// `a webview with label 'main' already exists`, паника в setup-хуке, SIGABRT
    /// на старте. Windows уцелел только потому, что своего конфига не имеет.
    ///
    /// ⚠ Проверять надо КАЖДЫЙ конфиг, а не базовый: беда ровно в том, что
    /// платформенный перекрывает базовый целиком. Новый такой файл от апстрима
    /// обязан падать здесь, а не у заказчика на проде.
    /// Файлы, из которых Tauri собирает описание окна. Базовый идёт первым.
    const WINDOW_CONFIGS: [(&str, &str); 4] = [
        ("tauri.conf.json", include_str!("../tauri.conf.json")),
        ("tauri.linux.conf.json", include_str!("../tauri.linux.conf.json")),
        ("tauri.macos.conf.json", include_str!("../tauri.macos.conf.json")),
        ("tauri.dev.conf.json", include_str!("../tauri.dev.conf.json")),
    ];

    fn windows_of(name: &str, raw: &str) -> Vec<serde_json::Value> {
        let config: serde_json::Value =
            serde_json::from_str(raw).unwrap_or_else(|e| panic!("{name} не разбирается как JSON: {e}"));
        config
            .get("app")
            .and_then(|app| app.get("windows"))
            .and_then(|w| w.as_array())
            .cloned()
            .unwrap_or_default()
    }

    /// Платформенный конфиг не имеет права нести чужое имя в заголовке.
    ///
    /// Сверяется с БАЗОВЫМ конфигом, а не с литералом «Volt»: переименование
    /// продукта тогда проходит одной правкой, а платформенный файл, отставший от
    /// него, падает здесь. Апстримные `tauri.linux.conf.json` и
    /// `tauri.macos.conf.json` приехали с `"title": "Thunderbolt"`, и поскольку
    /// окно строится ИЗ ЭТОГО описания, на Linux и macOS в списке окон стояло бы
    /// чужое имя.
    #[test]
    fn every_window_config_carries_the_product_name() {
        let base = windows_of(WINDOW_CONFIGS[0].0, WINDOW_CONFIGS[0].1);
        let expected = base
            .first()
            .and_then(|w| w.get("title"))
            .expect("базовый конфиг обязан объявлять заголовок окна")
            .clone();

        for (name, raw) in &WINDOW_CONFIGS[1..] {
            for (index, window) in windows_of(name, raw).iter().enumerate() {
                let Some(title) = window.get("title") else { continue };
                assert_eq!(
                    title, &expected,
                    "{name}: окно #{index} несёт заголовок {title}, а базовый конфиг — {expected}; \
                     окно строится из платформенного описания, значит под этим именем его и увидят",
                );
            }
        }
    }

    #[test]
    fn every_window_config_leaves_creation_to_this_module() {
        for (name, raw) in [
            ("tauri.conf.json", include_str!("../tauri.conf.json")),
            ("tauri.linux.conf.json", include_str!("../tauri.linux.conf.json")),
            ("tauri.macos.conf.json", include_str!("../tauri.macos.conf.json")),
            ("tauri.dev.conf.json", include_str!("../tauri.dev.conf.json")),
        ] {
            let config: serde_json::Value =
                serde_json::from_str(raw).unwrap_or_else(|e| panic!("{name} не разбирается как JSON: {e}"));
            let Some(windows) = config.get("app").and_then(|app| app.get("windows")).and_then(|w| w.as_array())
            else {
                continue; // конфиг окон не объявляет — он базовый не перекрывает
            };
            for (index, window) in windows.iter().enumerate() {
                assert_eq!(
                    window.get("create"),
                    Some(&serde_json::Value::Bool(false)),
                    "{name}: окно #{index} не объявляет \"create\": false — Tauri создаст его сам, \
                     и create() выше построит второе: «a webview with label `main` already exists» на старте",
                );
            }
        }
    }
}
