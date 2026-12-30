# macOS platform parity (Cursor Sync)

Branch: `cursor/macos-platform-parity-b0aa`  
Validated on: macOS Apple silicon cloud VM (Dec 2026).  
Test log: see PR / `macos-npm-test.log` artifact (`887` vitest tests, serial workers on darwin).

## Summary

| Area | Linux (reference) | macOS before | macOS after | Evidence |
|------|-------------------|--------------|-------------|----------|
| User data paths | `~/.config/Cursor/User`, `~/.cursor` | Documented in code but weaker tests | `~/Library/Application Support/Cursor/User`, `~/.cursor`; `CURSOR_DOT_DIR`; extension `globalStorageUri` override | `src/paths.ts`, `tests/paths.test.ts`, `tests/macos-platform-paths.test.ts` |
| APFS case-insensitivity | N/A | Denylist / glob case bugs possible | Case-aware denylist, `fs-path-compare`, path safety for `/var` vs `/private/var` | `src/fs-path-compare.ts`, `src/app-config-sync-path-safety.ts`, macOS platform tests |
| Settings / keybindings / snippets / extensions sync | Gist + app-storage | Same code paths | Same; enumeration + denylist hardened on darwin | `enumerateSyncFiles`, `npm test` |
| Workspace filters (`enabledPaths`, `excludeGlobs`) | Yes | Yes | Yes | `tests/paths.test.ts` |
| Gist + R2 storage keys | OS-agnostic keys | Yes | Yes | `tests/app-r2-storage.test.ts`, app-config suite |
| Sign-in / OTC / logout / URI handler | `onUri`, `asExternalUri` | Untested on darwin | Darwin-focused auth tests; OAuth redirect normalization | `tests/app-auth-darwin.test.ts`, `src/app-auth.ts` |
| Scheduled sync | Interval + checksum | Yes | Yes | `src/scheduler.ts`, `tests/scheduler.test.ts` |
| File watching | `FileSystemWatcher` for import-activation `pending.json` (not chokidar) | Yes | Workspace folder match across case/realpath | `src/chat-import-activate-watcher.ts`, macOS platform tests |
| Chat transcript import/export | `~/.cursor/chats`, SQLite helpers | **Broken** reads of any WAL database at rest (Apple SQLite error 14); writes failed with `/usr/bin/python3` | Read-only `immutable=1` retry when there is no WAL content, in the CLI, extension Python, and bundled scripts; `store.db` export includes the WAL and import drops a stale one | `src/transcripts-sqlite.ts`, `src/chat-store-files.ts`, `tests/chat-sqlite-darwin.test.ts` |
| Chat comparison | Checksum + `verifyChatImport` + fidelity | Same | Same | `tests/chat-bundle-fidelity.test.ts` |
| SQLite `state.vscdb` | WAL + busy_timeout + python runner | Reads failed at once on a lock | Reads wait 5 s, writes retry; a failed merge no longer copies a backup over the live DB (all platforms); vitest `maxWorkers: 1` on darwin avoids subprocess mock cross-talk | `vitest.config.ts`, `tests/vitest.setup.ts` |
| transport-chat skill install | Linux-only gate | Blocked on darwin | Linux + **darwin** install; scripts chmod via `chmod` | `src/install-skill-transport-chat.ts`, `tests/install-skill-transport-chat.test.ts` |
| transport-chat `cursor_running()` | pgrep AppImage | macOS Cursor not detected | pgrep patterns for `Cursor.app` / `cursor` | `resources/transport-chat/scripts/transport_chat.py` |
| transport-chat Python entrypoint | `import transport_chat` | **Broken** (`ACTIVATION_RESULT_PATH` not re-exported) | Module-level activation paths in `cursor_chat_io_common.py` | `tests/chat-sqlite-darwin.test.ts` |
| SecretStorage / Keychain | VS Code API | Yes | Logout timeout messaging tested on darwin | `tests/app-logout.test.ts` |
| VSIX packaging | `npm run package` | Not exercised | VSIX built; `cursor`/`code` CLI not on PATH in CI VM | `docs/macos-vsix-verify.md`, `cursor-sync-0.9.0-staging.14.vsix` |

## Expected capabilities not fully on any desktop OS

| Feature | Status | Notes |
|---------|--------|-------|
| Dedicated side-by-side chat diff UI | Not present | "Comparison" is checksum/fidelity/verify only |
| Full import-activation without `CURSOR_CLI` | Partial | Docs still Linux-forward; macOS needs `cursor` on PATH or CLI env |
| End-to-end URI login in headless VM | Untested | No Cursor.app in cloud VM; unit tests cover handler |
| Live `state.vscdb` import with Cursor running | Risk on all OS | WAL locks; extension warns to quit Cursor before finalize |

## macOS test harness notes

- `vitest.config.ts` sets `maxWorkers: 1` when `process.platform === "darwin"` to avoid sqlite3 CLI probe cache pollution between parallel tests (Linux CI unchanged).
- Long-running SQL fuzz corpora use extended per-test timeout in `tests/sqlite-script-safety.test.ts`.
- Integration tests use mocked `vscode`; sideload VSIX requires local Cursor install.

## Still broken or untestable on this macOS VM

| Item | Why |
|------|-----|
| Sideload activate + manual sync smoke | `cursor` / `code` not on PATH; no GUI Cursor session |
| URI deep-link login E2E | Requires OS opening `cursor://…` into a real Cursor window |
| transport-chat against live Cursor | Depends on user `CURSOR_CLI` and running app |
| iOS / web | Out of scope |