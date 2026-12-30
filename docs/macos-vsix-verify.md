# macOS VSIX packaging and verification

Branch: `cursor/macos-platform-parity-b0aa`  
Date: 2026-12-30 (Cloud Agent VM, darwin; rebuilt after `f985c19`)

## Preconditions

After a 3-minute coordination wait, `git status` showed in-progress macOS parity work (modified `src/*`, new `tests/macos-platform-paths.test.ts`, etc.). Packaging used the working tree as-is.

## Package command (no publish)

From repo root:

```bash
npm run package
```

Equivalent to:

```bash
npm run build && vsce package --no-dependencies
```

`package.json` does **not** invoke `vsce publish`.

### Package result

- **Exit code:** 0
- **VSIX path:** `/Users/lume/agent/repos/cursor-sync/cursor-sync-0.9.0-staging.14.vsix`
- **Size:** ~332 KB (21 files)
- **Version:** `0.9.0-staging.14` (publisher `MarceloBarella`)
- **Note:** `vsce` warned `LICENSE, LICENSE.md, or LICENSE.txt not found` (existing repo state).

`npm run build` (used by package) runs `tsc --noEmit` on `tsconfig.json` only, plus esbuild, `verify-bundle-meta.mjs`, and vitest subsets `hardcoded-sync-paths` / `bundle-graph-probes` (17 tests passed).

## Tests (`npm test`)

```bash
npm test
```

**Exit code:** 1 — fails at `tsc --noEmit -p tsconfig.test.json` before vitest:

```
tests/macos-platform-paths.test.ts(81,21): error TS2352: Conversion of type '{ uri: { fsPath: string; }; }[]' to type 'readonly WorkspaceFolder[]' may be a mistake because neither type sufficiently overlaps with the other. If this was intentional, convert the expression to 'unknown' first.
  Type '{ uri: { fsPath: string; }; }' is missing the following properties from type 'WorkspaceFolder': name, index
```

Full test suite was not green at packaging time; VSIX still built because `build` / `package` do not run `tsconfig.test.json` or full vitest.

## Cursor / VS Code CLI

On this VM:

- `cursor` — not on `PATH`
- `code` — not on `PATH`

No `--install-extension` smoke test was run here.

### Manual install (macOS)

```bash
# Cursor (typical)
cursor --install-extension /path/to/cursor-sync-0.9.0-staging.14.vsix

# VS Code
code --install-extension /path/to/cursor-sync-0.9.0-staging.14.vsix
```

Or: Command Palette → **Extensions: Install from VSIX...**

## VSIX structure validation (CLI)

```bash
unzip -t cursor-sync-0.9.0-staging.14.vsix
# No errors detected in compressed data

npx vsce ls cursor-sync-0.9.0-staging.14.vsix
```

Key entries: `package.json`, `dist/extension.js`, `resources/sidebar/webview.js`, `assets/icon.png`, transport-chat resources under `resources/transport-chat/`.

## Suggested macOS smoke checks after install

1. Reload window; confirm **Cursor Sync** activity bar icon and sidebar webview load.
2. **Settings** tab: paths resolve under `~/Library/Application Support/Cursor` (not hardcoded Linux paths).
3. Run unit tests locally after fixing `tests/macos-platform-paths.test.ts` typing: `npm test`.
4. Optional: `npm run lint` (`tsc --noEmit` on main tsconfig).

## Artifacts

No UI screenshot captured (no IDE CLI on VM to show extension UI). VSIX file remains in repo root (typically gitignored or local-only; do not commit `.vsix` unless release process requires it).