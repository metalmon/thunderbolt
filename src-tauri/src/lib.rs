/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// These modules are used by Tauri's command system through macros
// The compiler can't see the usage, so we allow dead_code warnings
// Fork: file search over the user's own folders (glossa linked in). Behind a feature
// so the mobile targets, which have no folders to search, carry none of its tree.
pub mod cli_installer;
pub mod cli_path;
#[allow(dead_code)]
pub mod commands;
#[cfg(desktop)]
pub mod file_search;
pub mod fork_boot_log;
pub mod fork_main_window;
pub mod fork_page_fetch;
pub mod oauth_server;
pub mod platform_utils;
#[cfg(any(target_os = "linux", test))]
mod preview_guard;
pub mod sandbox;
#[cfg(desktop)]
mod tray;
#[cfg(any(target_os = "macos", target_os = "ios", test))]
mod webview_recovery;

#[cfg(any(target_os = "windows", target_os = "linux", target_os = "ios", desktop))]
use tauri::Manager;

// Shared app builder function
pub fn create_app() -> tauri::Builder<tauri::Wry> {
    let mut builder = tauri::Builder::default();

    #[cfg(any(target_os = "macos", target_os = "ios"))]
    {
        builder = webview_recovery::native::configure(builder);
    }

    // Single-instance: focus existing window when a second instance is launched (desktop only)
    #[cfg(desktop)]
    {
        builder = builder.manage(tray::TrayState::default());
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Err(error) = commands::show_main_window(app.clone()) {
                eprintln!("Could not restore the main window: {error}");
            }
        }));
    }

    // Core plugins that are always enabled
    builder = builder
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        // Fork: native "Save As" dialog for the document-chip "Download and open"
        // action (see src/fork/documents/file-actions.ts).
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_haptics::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_passkey::init())
        .plugin(platform_utils::init())
        // Sandboxed-content host: dedicated `sandbox:` origin that serves agent /
        // MCP-app HTML with its OWN CSP header, so it doesn't inherit the app's
        // strict CSP (see sandbox.rs). State holds the id→content map.
        .manage(sandbox::SandboxStore::default())
        .register_uri_scheme_protocol("sandbox", sandbox::protocol_handler)
        .invoke_handler(tauri::generate_handler![
            commands::show_main_window,
            commands::hide_main_window,
            #[cfg(desktop)]
            tray::initialize_tray,
            commands::set_interface_style,
            commands::start_oauth_server,
            commands::stop_oauth_server,
            commands::install_thunderbolt_cli,
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            webview_recovery::native::retry_webview_after_crash,
            fork_boot_log::fork_boot_log,
            sandbox::store_sandbox_content,
            sandbox::revoke_sandbox_content,
            #[cfg(desktop)]
            file_search::commands::file_search_folders,
            #[cfg(desktop)]
            file_search::commands::file_search_status,
            #[cfg(desktop)]
            file_search::commands::file_search_add,
            #[cfg(desktop)]
            file_search::commands::file_search_remove,
            #[cfg(desktop)]
            file_search::commands::file_search_set_enabled,
            #[cfg(desktop)]
            file_search::commands::file_search_query,
            #[cfg(desktop)]
            file_search::commands::file_search_read,
            #[cfg(desktop)]
            file_search::commands::file_search_rename,
            #[cfg(desktop)]
            file_search::commands::file_search_find,
            #[cfg(desktop)]
            file_search::commands::file_search_index,
            #[cfg(desktop)]
            file_search::commands::file_search_forget_everything,
            #[cfg(desktop)]
            file_search::commands::file_search_source,
            #[cfg(desktop)]
            file_search::commands::file_search_pick_folder,
            fork_page_fetch::fork_resolve_host,
            fork_page_fetch::fork_fetch_pinned,
            commands::add_cli_dir_to_path,
            commands::cli_path_target,
            fork_boot_log::fork_boot_log,
            sandbox::store_sandbox_content,
            sandbox::revoke_sandbox_content,
            commands::save_document_as,
        ]);

    #[cfg(debug_assertions)]
    {
        // tauri-plugin-devtools pulls in reqwest 0.13 (rustls). On iOS dev builds the rustls
        // stack panics on first HTTPS call without an explicit crypto provider — release builds
        // exclude this plugin entirely so they're unaffected.
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        builder = builder.plugin(tauri_plugin_devtools::init());
    }

    // Native backstop for the frontend rule that keeps external links out of Linux previews.
    #[cfg(target_os = "linux")]
    {
        builder = builder.plugin(preview_guard::init());
    }

    // macOS window vibrancy is configured declaratively in tauri.macos.conf.json
    // (`windowEffects: hudWindow` + `transparent` + `macOSPrivateApi` +
    // `titleBarStyle: Overlay` for the overlaid traffic lights), a platform
    // config Tauri auto-merges over the opaque base window in tauri.conf.json.
    // These are scoped to macOS on purpose: a transparent WebView2 window would
    // break compositing on Windows (dead scrollbars). The frontend keeps the
    // main content pane opaque and paints the left sidebar translucent so only
    // it reads as glass (see `.mac-vibrancy` in src/index.css).
    // `followsWindowActiveState` flattens the blur while the window is inactive,
    // matching native macOS apps.

    // Frameless main window on Windows/Linux: hide the native title bar and let
    // the frontend paint its own min/maximize/close controls at the top-right
    // (`WindowControls`), matching the platform convention while keeping the
    // opaque, edge-to-edge canvas. macOS uses `titleBarStyle: Overlay` from
    // tauri.macos.conf.json instead — setting `decorations: false` there would
    // strip the native traffic lights, so the borderless flag is scoped to the
    // custom-controls platforms.
    // The app's ONE setup closure. `Builder::setup` assigns rather than appends, so
    // a second call would discard this one — every platform's and every feature's
    // startup work is cfg'd inside this single closure, and
    // `the_app_is_built_with_exactly_one_setup_closure` holds that line.
    builder = builder.setup(|_app| {
        fork_main_window::create(_app.handle())?;

        #[cfg(any(target_os = "windows", target_os = "linux"))]
        if let Some(window) = _app.get_webview_window("main") {
            let _ = window.set_decorations(false);
        }

        // Fork: the file search's folders and the index beside the installation.
        // A failed data directory must not abort startup: this is now the ONE
        // setup closure, so `?` here would take every other platform's startup
        // work down with it and leave the app with no window at all.
        #[cfg(desktop)]
        if let Ok(app_data) = _app.path().app_data_dir() {
            _app.manage(file_search::commands::state_for(app_data));
            // One pass at boot, so a folder changed while the app was closed is
            // searchable without the user having to touch anything.
            let state = _app
                .state::<file_search::commands::FileSearchState>()
                .inner()
                .clone();
            tauri::async_runtime::spawn_blocking(move || {
                // Fork: not a bare pass. A boot pass that fails — most often because a
                // worker from the previous launch still holds the index lock — used to
                // be the only one there was, and its failure was discarded, leaving the
                // search to answer "still collecting" until the next restart. See
                // `collect_at_startup`.
                state.collect_at_startup();
            });
        }

        #[cfg(target_os = "ios")]
        if let Some(window) = _app.get_webview_window("main") {
            let _ = window.with_webview(|webview| {
                use objc2_ui_kit::UIView;
                // SAFETY: on iOS `inner()` returns the WKWebView, a UIView subclass.
                unsafe {
                    let view = &*(webview.inner() as *const UIView);
                    view.setOpaque(true);
                }
            });
        }

        Ok(())
    });

    // WebKitGTK's WASM optimizing JIT tier (OMG) leaks native memory when repeatedly
    // recompiling wa-sqlite's WASM module (used via IDBBatchAtomicVFS, PowerSync's OPFS
    // fallback on this platform - see getPowerSyncOptions in src/db/powersync/database.ts),
    // eventually OOM-killing the WebKitWebProcess. Disabling just the OMG tier (baseline
    // JIT stays on) avoids it. Must be set before the webview is created, since WebKitGTK
    // reads JSC_* env vars at its own init time. Remove once upstream WebKit fixes this
    // (tracked at https://bugs.webkit.org/show_bug.cgi?id=319572).
    #[cfg(target_os = "linux")]
    {
        std::env::set_var("JSC_useOMGJIT", "false");
    }

    // `transparent: true` now lives only in tauri.macos.conf.json, so the iOS
    // WKWebView is opaque by default. This belt-and-suspenders call keeps it
    // opaque regardless: a non-opaque webview would let the root view
    // controller's systemBackgroundColor — white in light mode, black in dark —
    // bleed through the status-bar and home-indicator safe areas, so the status
    // bar reads as white on the light theme. Forcing opaque makes those regions
    // paint the web canvas (the themed --color-background) instead.
    // (The opaque-webview call itself lives in the single setup closure above.)

    builder
}

// Android/iOS entry point for Tauri 2 mobile builds
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    std::env::set_var("RUST_BACKTRACE", "1");

    create_app()
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, _event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event {
                if let Err(error) = commands::show_main_window(_app.clone()) {
                    eprintln!("Could not restore the main window: {error}");
                }
            }
        });
}

#[cfg(test)]
mod tests {
    /// `Builder::setup` ASSIGNS its closure (`self.setup = Box::new(setup)`), so a
    /// second call silently discards the first — and the loss type-checks. The
    /// platform blocks that each wanted one happened not to overlap; the file
    /// search's managed state does overlap them, and on Windows every command
    /// would have failed with "state not managed". One closure, cfg'd inside.
    #[test]
    fn the_app_is_built_with_exactly_one_setup_closure() {
        let source = include_str!("lib.rs");
        assert_eq!(
            source.matches(concat!(".setup", "(")).count(),
            1,
            "a second Builder::setup would overwrite the first"
        );
    }

    /// Every file-search command is reachable only where the module exists.
    ///
    /// The module is `#[cfg(desktop)]`, so an entry without the same attribute does
    /// not merely ship a dead command — it fails to COMPILE for Android with
    /// `E0433: cannot find module or crate file_search`. Nothing on a desktop machine
    /// sees it: the cfg is true there, so `cargo check`, the test suite and the
    /// Windows and Linux builds are all green while the mobile leg is broken. That is
    /// exactly how `file_search_index` and `file_search_forget_everything` reached CI
    /// without theirs on 22.12.2026, and the Android job is the only thing that said
    /// so.
    #[test]
    fn every_file_search_command_is_gated_to_desktop() {
        let source = include_str!("lib.rs");
        let ungated: Vec<&str> = source
            .lines()
            .zip(std::iter::once("").chain(source.lines()))
            .filter(|(line, previous)| {
                line.trim_start().starts_with("file_search::commands::")
                    && previous.trim() != "#[cfg(desktop)]"
            })
            .map(|(line, _)| line.trim())
            .collect();
        assert!(
            ungated.is_empty(),
            "these commands would break the Android build: {ungated:?}"
        );
    }
}
