#!/usr/bin/env bun
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Acceptance checks for an ASSEMBLED master that need no compiler.
 *
 * They exist because the expensive gates cannot always run here: a full
 * `cargo check` of the desktop tree has been killed by low memory more than
 * once, and a patch branch cannot catch these faults at all — each one only
 * exists once the branches are cherry-picked together.
 *
 * Every check below is a real failure that reached `build-all.yml` and broke
 * every platform at once:
 *
 *  1. A command registered in `generate_handler!` with no `#[tauri::command]`
 *     behind it. `generate_handler!` resolves names at compile time into
 *     `__cmd__<name>`, so this is a hard build error. It happened because one
 *     branch deleted a command while the commit removing its registration was
 *     skipped as empty during assembly.
 *  2. More than one `Builder::setup` closure. `setup` ASSIGNS its closure, so
 *     a second call silently discards the first and the loss type-checks.
 *  3. A module declared with `mod x;` whose file is missing — the shape a
 *     half-applied branch leaves behind.
 *
 * Run from the repo root on the assembled tree, before pushing master:
 *     bun dev-local/check-assembled-tree.mjs
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const root = 'src-tauri/src'

const sourcesUnder = (dir) =>
  readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry)
    return statSync(path).isDirectory() ? sourcesUnder(path) : path.endsWith('.rs') ? [path] : []
  })

const files = sourcesUnder(root)
const text = Object.fromEntries(files.map((path) => [path, readFileSync(path, 'utf8')]))
const problems = []

// 1. every registered command exists
const lib = text[join(root, 'lib.rs')]
const defined = new Set()
for (const source of Object.values(text)) {
  const lines = source.split('\n')
  lines.forEach((line, i) => {
    // Both spellings appear in this crate: `#[tauri::command]` and a bare
    // `#[command]` where the macro is imported. Accept either, with or without
    // arguments (`#[command(rename_all = "...")]`).
    const attribute = line.trim()
    if (!attribute.startsWith('#[command') && !attribute.startsWith('#[tauri::command')) {
      return
    }
    const declaration = lines.slice(i + 1, i + 5).find((next) => next.includes('fn '))
    const name = declaration?.split('fn ')[1]?.split(/[(<]/)[0]?.trim()
    if (name) {
      defined.add(name)
    }
  })
}

const handlerList = lib.split('generate_handler![')[1]?.split(']);')[0]
if (!handlerList) {
  problems.push('не нашёл список generate_handler! в lib.rs')
} else {
  const registered = handlerList
    .split('\n')
    .map((entry) => entry.trim().replace(/,$/, ''))
    .filter((entry) => entry && !entry.startsWith('#') && !entry.startsWith('//'))
    .map((entry) => entry.split('::').pop())
  const missing = registered.filter((name) => !defined.has(name))
  if (missing.length > 0) {
    problems.push(`зарегистрированы команды, которых нет: ${missing.join(', ')}`)
  }
}

// 2. exactly one setup closure
const setups = (lib.match(/\.setup\(/g) ?? []).length
if (setups !== 1) {
  problems.push(`замыканий Builder::setup должно быть одно, найдено ${setups} — второе молча отменяет первое`)
}

// 3. no module declared without its file
for (const [path, source] of Object.entries(text)) {
  const dir = path.replace(/[\\/][^\\/]+$/, '')
  const stem = path.replace(/^.*[\\/]/, '').replace(/\.rs$/, '')
  for (const [, name] of source.matchAll(/^\s*(?:pub\s+)?mod\s+([a-z_0-9]+);/gm)) {
    const candidates =
      stem === 'lib' || stem === 'main' || stem === 'mod'
        ? [join(dir, `${name}.rs`), join(dir, name, 'mod.rs')]
        : [join(dir, stem, `${name}.rs`), join(dir, stem, name, 'mod.rs')]
    if (!candidates.some((candidate) => files.includes(candidate))) {
      problems.push(`${path}: объявлен mod ${name}, а файла нет`)
    }
  }
}

if (problems.length > 0) {
  console.error('Собранное дерево не готово к отправке:')
  for (const problem of problems) {
    console.error(`  — ${problem}`)
  }
  process.exit(1)
}

console.log(`Собранное дерево в порядке: команд ${defined.size}, одно замыкание setup, все модули на месте.`)
