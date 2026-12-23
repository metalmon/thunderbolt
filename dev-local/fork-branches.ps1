# Single source of truth for the fork's patch branches (6-branch license-clean model).
# Dot-source this file: . "$PSScriptRoot/fork-branches.ps1"
# NOTE: update this list (not rebuild-master.ps1) when the branch set changes.
#
# Apply order matters:
#   - fork/additive first — new fork-owned files (src/fork/**, zeroclaw-integration/**),
#     never conflicts;
#   - fork/rebrand before fork/lingui-ru — rebrand strings feed the catalogs;
#   - fork/lingui-ru (was fork/i18n + fork/i18n-locales) — the fork's i18n now
#     rides upstream's own Lingui (as of 0.1.129). All this branch adds is the
#     Russian catalog + trimming the shipped set to en/ru/en-XA (drops upstream's
#     de/es/fr/ja/pt-BR) + the src/i18n locale-registry edits. The old i18next
#     branches fork/i18n + fork/i18n-locales are RETIRED (frozen at 0.1.124,
#     superseded by upstream Lingui); their refs are kept only for archaeology.
#     The per-feature Lingui macro wraps live on their own feature branches.
#   - fork/voice-gemini-live after fork/hooks — adds ONLY the Gemini Live engine
#     (src/voice/engine/gemini-live-engine.ts) into upstream's existing voice router,
#     plus the backend relay route + voice.tsx UI seams. Forward-ported cleanly onto
#     0.1.129 (the feared "redesign" was a plain rebase — upstream owns the router and
#     all other engines; the fork only slots one more in). BYOK key refactor is a
#     separate follow-up (see memory gemini-byok-key-refactor).
#   - fork/anon-agent-manage after voice — a self-contained, removable seam that
#     relaxes custom-agent management for anonymous (local-only) accounts; lifts
#     out cleanly once stable/synced accounts land;
#   - fork/linux-window-resize after fork/hooks — thin-seam branch: Linux edge/corner
#     resize for frameless windows (additive src/fork/window-resize/** + one import
#     and call in src/app.tsx + core:window:allow-start-resize-dragging in
#     capabilities/default.json). Applies after fork/hooks, which also edits
#     app.tsx and capabilities; rerere replays the seam merge.
#   - fork/sandbox-host before fork/dev — adds frame-src to tauri.conf CSP (fork/dev
#     also edits that block: worker-src); rerere replays the two-line CSP merge.
#   - fork/spinner near the end (after the content-editing branches) — it swaps
#     lucide Loader2 for the Volt <Spinner> across many UI files; applying it after
#     i18n/hooks/voice have wrapped/edited those files keeps the Loader2-line diffs
#     conflict-free. i18n-neutral (no locales touched).
#   - fork/perf near the end, same reason — GPU-smooth panel/overlay animation
#     tweaks (drop backdrop-blur on moving surfaces, transform-slide the sidebar,
#     remove the detail-panel glow) across many UI primitives; apply after the
#     content branches so its class-string diffs stay conflict-free.
#   - fork/chat-scroll after fork/perf — one-line UX fix in upstream
#     assistant-message.tsx: hold the last-message viewport reserve after the
#     answer settles (ChatGPT/Claude pattern) so a short reply doesn't yank the
#     pinned question back up. Applies after fork/hooks, which also edits that
#     file (a different line — the ui:// chip dispatch), so no conflict.
#   - fork/chat-density after fork/chat-scroll — two presentational classes that
#     tighten the vertical rhythm of a turn (the 24px above every reasoning/tool
#     row, and the 16px between message blocks). Upstream files, removable: drop
#     the branch to get upstream's spacing back.
#   - fork/a11y-craft after fork/chat-density — six accessibility/craft repairs a
#     design critique found in upstream components: the pinned-skill chip truncates
#     a long Russian name instead of pushing its neighbours out of the scroller;
#     the confidential-model badge sets "Private" solid instead of transparent text
#     clipped out of a gradient; a file card separates hover from keyboard focus;
#     two thumbnail labels take a named radius; the attachment's remove control
#     gets a real touch target; and a /skill token's state is told by a mark rather
#     than by colour alone. All upstream files and all removable — drop the branch
#     to get upstream's behaviour back. It shares src/index.css with fork/perf and
#     fork/dev but touches only the .skill-token rules, so its position is free.
#   - fork/miniapp-chrome after fork/chat-scroll — the host's own floating
#     controls over a mini app (Select / Chat) reduced to icons, so they stop
#     covering whatever the customer's page puts in its bottom-right corner.
#     One upstream file (src/mini-apps/mini-app-page.tsx), presentational only,
#     removable; no overlap with fork/hooks, which edits the bridge instead.
#   - fork/hide-integrations near the end — TEMPORARY, removable: hides Google/
#     Microsoft integrations + disables the connect-integration skill until the
#     backend has OAuth creds. Delete this line (and the branch) once configured.
#   - fork/docx-viewer RETIRED at 0.1.175 — upstream 0.1.174 shipped its own
#     paginated docx preview and now depends on docx-preview itself, and it rewrote
#     every upstream file that branch edited. The one thing it carried that upstream
#     still does not do is choosing WHERE a file is saved: that lives on as
#     `saveFileAs` (fork/additive) plus one seam in the artifact actions
#     (fork/hooks). The branch ref stays for archaeology; never re-add it.
#   - fork/server-address anywhere before fork/dev — it owns
#     src/lib/server-connection.ts alone. It REVERSES an upstream expectation
#     (upstream pins a schemeless "example.com" as invalid input), so the test
#     edit travels with it; a rebase that drops the test hunk leaves the suite
#     red rather than silently losing the fix.
#   - fork/dev last so local dev/build overrides win.

$ForkBranches = @(
    "fork/additive",
    "fork/rebrand",
    "fork/lingui-ru",
    "fork/hooks",
    "fork/linux-window-resize",
    "fork/voice-gemini-live",
    "fork/anon-agent-manage",
    "fork/sandbox-host",
    "fork/spinner",
    "fork/perf",
    "fork/chat-scroll",
    "fork/chat-density",
    "fork/a11y-craft",
    "fork/miniapp-chrome",
    "fork/hide-integrations",
    "fork/perm-title-interim",
    # A server address typed without a scheme still connects. Self-contained:
    # src/lib/server-connection.ts and its test, which no other branch touches,
    # so its position is free.
    "fork/server-address",
    # llama.cpp and LM Studio as first-class providers: device-local model rows,
    # the window and reasoning options asked of the server, keyless endpoints.
    # Applied here because its seams (src/ai/fetch.ts, src/acp/built-in-adapter.ts,
    # src/dal/models.ts, src/db/tables.ts) are all files earlier branches edit —
    # the models-table enum in particular, which fork/hooks also widens, and that
    # one conflict is a list, so union is the right resolution there.
    # Before fork/local-web-fetch so that branch keeps landing last on fetch.ts.
    "fork/local-models",
    # Reading a page without the Pro lane. Applied late on purpose: its seams sit
    # in src/ai/fetch.ts, src/lib/tools.ts and src/integrations/thunderbolt-pro,
    # all of which earlier branches also edit, so it lands on a tree that already
    # carries theirs rather than making them land on its.
    # File search over the user's own folders: glossa's crates linked into the
    # desktop binary behind the `file-search` feature. Applied here because its
    # seams sit in files earlier branches already edit — src/lib/tools.ts and
    # tool-metadata.ts, src/app.tsx, the settings sidebar, capabilities/default.json
    # — and BEFORE fork/local-web-fetch so that branch keeps landing last on
    # tools.ts. It also reaches src/fork/mcp/resource-intake.ts from fork/additive,
    # which applies first, so its deferred import resolves on the assembled tree.
    #
    # ⚠ СТОЛКНОВЕНИЕ, КОТОРОЕ БУДЕТ КАЖДУЮ СБОРКУ, и как его разрешать.
    # Эта ветвь свела два платформенных вызова `Builder::setup` в src-tauri/src/lib.rs
    # в ОДИН (иначе её собственный блок отменил бы чужой: setup ПРИСВАИВАЕТ). То же
    # сведение несёт fork/hooks, которой нужен обработчик запроса нового окна —
    # он вешается только на строитель окна, то есть окно приходится создавать в
    # setup. Обе правки трогают одни строки, поэтому при отборе будет конфликт.
    # Разрешать ТАК: взять сторону уже собранного master целиком (там установка
    # одна), а правку форка вывести заново — вставить `fork_main_window::create`
    # первой строкой внутрь неё. ⚠ НЕ объединением: объединение даёт две
    # установки, то есть молча отменённую. Ловится двумя тестами —
    # `the_app_is_built_with_exactly_one_setup_closure` (лишняя установка) и
    # `the_app_builds_its_main_window_through_this_module` (потерянное создание
    # окна). Правильное лечение — перенести сведение отсюда на fork/hooks, но это
    # 26 отборов поверх, и до отправки этой ветви оно не окупается.
    "fork/file-search",
    "fork/local-web-fetch",
    # Own branch because `cli/` is upstream's fastest-moving tree (40 commits in
    # its last 90 days) and touches nothing the other branches do, so its
    # conflicts stay out of theirs. Applied late, but before fork/dev, whose
    # release matrix builds what this branch names.
    "fork/cli",
    "fork/dev"
)
