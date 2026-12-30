# macOS platform parity inventory (draft)

Branch: `cursor/macos-platform-parity-b0aa`  
Generated: 2026-12-29  
Scope: Linux-oriented features and platform-specific paths in the Cursor Sync VS Code extension (`/agent/repos/cursor-sync`).

This inventory maps each sync/chat/auth area to source files, runtime behavior on **darwin**, known **gaps vs Linux** (where Linux was the primary dev/QA target), and **test references**.

---

## 1. Platform abstraction

| Item | Files / symbols | Darwin handled? | Linux vs darwin gaps | Tests |
|------|-----------------|-----------------|----------------------|-------|
| Sync root resolution | `src/paths.ts`: `resolveEffectiveUserHome`, `defaultSyncRoots`, `resolveSyncRoots`, `deriveCursorUserDirFromGlobalStorage` | Yes — `darwin` → `~/Library/Application Support/Cursor/User` + `~/.cursor` | Linux uses `XDG_CONFIG_HOME` or `~/.config`; macOS ignores XDG for `cursorUser`. `CURSOR_DOT_DIR` overrides `dotCursor` on all platforms. Extension `globalStorageUri` can override `cursorUser` when basename chain is `User/globalStorage/...` (portable/user-data-dir layouts). | `tests/paths.test.ts` (darwin block), `tests/sync-roots-context.test.ts`, `tests/sync-roots-data-loss.test.ts` (XDG decoy; Linux-focused) |
| Runtime helpers | `src/os-runtime.ts`: `nodePlatform`, `isWin32Platform`, `transportChatSubprocessEnv`, subprocess allowlist (`python3`, `sqlite3`, `chmod`, …) | Yes — darwin is non-win32; PATH resolution uses Unix rules | `transportChatSubprocessEnv` passes `HOME`, `XDG_*`, `CURSOR_DOT_DIR` to Python children (relevant when Linux paths are simulated). `PATHEXT` only on win32. | `tests/os-runtime-subprocess.test.ts`, `tests/transport-chat-path-isolation.test.ts` |
| Extension-facing roots | `src/sync-roots.ts`: `resolveExtensionSyncRoots`, `resolveUserHomeDir` | Yes — delegates to `nodePlatform()` + context | None structural; same as `paths.ts`. | `tests/sync-roots-context.test.ts` |
| AST guard (no hardcoded homes) | `tests/sync-path-ast-guard.ts` | N/A (CI guard) | Flags literals like `/home/`, `/Users/`, `~/Library/` in `src/` | Wired in test suite |

---

## 2. Settings / keybindings / snippets / extensions sync (Gist + app storage)

| Item | Files / functions | Darwin handled? | Linux vs darwin gaps | Tests |
|------|-------------------|-----------------|----------------------|-------|
| Enumerated paths | `src/paths.ts`: `getDefaultEnabledPaths`, `getSyncEnumerationConfig`, `enumerateSyncFiles`, `listSymlinkSyncKeysUnderRoots`, `isSyncKeyExcludedByConfig` | Yes — uses resolved roots | Denylist (`extensions/`, `logs/`, `*.db`, etc.) is path-layout-agnostic. VSIX cap 50MB. | `tests/paths.test.ts` (enumerate) |
| `enabledPaths` / `excludeGlobs` | `package.json` defaults; `paths.ts` splits `cursorUserGlobs` vs `dotCursorGlobs` | Yes | User config only; no OS branch. | `tests/paths.test.ts` |
| Packaging + manifest `sourceOS` | `src/packaging.ts`: `packageFiles` sets `sourceOS: nodePlatform()`; `src/types.ts` `Manifest.sourceOS` | Yes — records `darwin` on Mac pushes | Metadata only; pulls do not reject cross-OS manifests. Fixtures overwhelmingly use `sourceOS: "linux"`. | `tests/packaging.test.ts` (`process.platform`) |
| Gist push/pull | `src/push.ts`, `src/pull.ts`, `src/gist.ts` | Yes | E2E envelope via `e2e/gate.js`, `e2e/gist-bundle.js`. App session redirects push to R2 (`hasAppSession` → `executePushAppConfigs`). | `tests/push-pull-debug.test.ts`, `tests/e2e-crypto.test.ts`, many app-config tests with `sourceOS: "linux"` |
| Extensions list generation | `src/extensions.ts`: `generateExtensionsJson`, install/uninstall on pull | Yes — VS Code API | Extension IDs are cross-platform; platform-specific extension binaries are not synced. | Exercised via pull tests indirectly |
| Conflicts / rollback | `src/conflicts.ts`, `src/rollback.ts` | Yes | File paths from sync keys; OS-agnostic. | Conflict flows in scheduler/pull tests |
| Export/import one-shot Gist | `src/export.ts`, `src/import.ts` | Yes | Same enumeration as push/pull. | Import/export tests in suite |

---

## 3. Workspace sync filters (`enabledPaths`, `excludeGlobs`)

| Item | Files | Darwin? | Gaps | Tests |
|------|-------|---------|------|-------|
| Settings-driven filters | `paths.ts` + `package.json` `cursorSync.enabledPaths`, `cursorSync.excludeGlobs` | Yes | Linux QA emphasized XDG vs real `cursorUser` (`sync-roots-data-loss`); filters themselves are OS-neutral. | `tests/paths.test.ts` |
| App-storage scan respects filters | `src/app-config-local-scan.ts`: `scanLocalAppConfigFiles`, compares saved vs current `enabledPaths`/`excludeGlobs` | Yes | Uses `resolveSyncRoots(nodePlatform(), context)`. | `tests/app-configs*.test.ts` |

---

## 4. Gist and R2 storage paths

| Item | Files | Darwin? | Gaps | Tests |
|------|-------|---------|------|-------|
| Gist file naming | `src/paths.ts`: `syncKeyToGistFileName` / `gistFileNameToSyncKey`; transcript `src/transcript-bundle.ts` | Yes | Logical keys `cursor-user/...`, `dot-cursor/...` — not OS paths. | `tests/paths.test.ts` |
| Chat Gist filenames | `src/chat-bundle-format.ts` (`CHAT_BUNDLE_GIST_FILE_NAME`, collection variant); `src/export-gist-chat.ts`, `src/import-gist-chat.ts` | Yes | Encrypted via `e2e/chat-payload-crypto.ts`, `chat-gist-crypto.ts`. | `tests/chat-gist-export-import.test.ts`, `tests/export-current-gist-chat.test.ts` |
| Transcript Gist manifest | `src/transcripts-export.ts` (`sourceOS: nodePlatform()` in bundle v2); `src/transcripts-import-execute.ts` | Yes | Bundle metadata records exporting OS. | `tests/transcripts-export-import-fidelity.test.ts` (fixtures: `linux`) |
| R2 credentials + keys | `src/app-r2-storage.ts`: `getR2StorageCredentials`, `buildScopedObjectKey`, `putR2Object` / `getR2Object` | Yes | Object keys = API `prefix` + sync key segments; no OS in key path. | `tests/app-configs.test.ts`, `tests/app-storage-staging*.test.ts` |
| Encrypted R2 payloads | `src/e2e/r2-storage.ts`, `src/app-configs.ts` (push/pull/reconcile) | Yes | Same gate as Gist E2E. | `tests/e2e-crypto.test.ts`, app-config push/pull safety tests |
| Manifest payload (app storage) | `src/e2e/manifest-payload.ts`, `src/e2e/configs-sync.ts` | Yes | Embedded `Manifest` includes `sourceOS` from local `packageFiles`. | `tests/configs-legacy-payload.test.ts` |

---

## 5. Sign-in, OTC handoff, logout (URI / deep links)

| Item | Files / functions | Darwin? | Gaps | Tests |
|------|-------------------|---------|------|-------|
| URI handler registration | `src/extension.ts` → `registerAppAuthUriHandler`; `package.json` `activationEvents`: `onUri` | Yes — `vscode.window.registerUriHandler` | macOS relies on Cursor/`vscode` URL scheme + `vscode.env.asExternalUri` (same as Linux desktop). | `tests/app-auth.test.ts` |
| Callback detection | `src/app-auth.ts`: `isAuthCallbackUri`, `formatAuthCallbackUri`, `buildAuthRedirectUri`, `handleAuthCallbackUri`, `consumePendingAuthCallback`, `findAuthCallbackUriInArgv` | Yes — schemes `cursor` / `vscode` | Cold-start handoff via `process.argv` (`--open-url`); behavior depends on OS launcher, not branched in code. | `tests/app-auth.test.ts` |
| OTC / manual code | `executeEnterAppAuthCode`, `completeLoginWithCode`, `exchangeCodeForSessionToken` | Yes | No OS branch. | `tests/app-auth.test.ts` |
| Logout + secret cleanup | `executeLogoutAppSession`, `PENDING_SECRET_CLEAR_KEY`, coordination in `app-session-coordination.ts` | Yes | SecretStorage timeout messaging assumes keyring UI (macOS Keychain). | `tests/app-logout-coordination.test.ts` (`sourceOS: linux` in manifests) |
| GitHub PAT | `src/auth.ts` — `SecretStorage` key `cursorSync.githubPAT` | Yes | Same SecretStorage backend on darwin. | Auth flows in integration tests |

---

## 6. “Chat comparison” (checksum / fidelity / verify — not a dedicated diff UI)

There is **no** command named “compare chats.” Relevant behaviors:

| Item | Files | Darwin? | Gaps | Tests |
|------|-------|---------|------|-------|
| Settings checksum compare (scheduler / Sync Now) | `src/scheduler.ts`: `determineSyncAction`; `src/app-configs.ts`: `determineAppStorageSyncAction` | Yes | Compares manifest checksums vs local files under resolved roots. | `tests/scheduler.test.ts` (manifests use `sourceOS: "linux"`) |
| Post-import disk verify | `src/chat-import-verify.ts`, command `cursorSync.verifyChatImport` | Yes — `globalStateDbPath` via `resolveExtensionSyncRoots` | Checks store.db, sidebar rows, activation artifacts. | `tests/chat-import-verify.test.ts` |
| Bundle fidelity summary | `src/chat-bundle-fidelity.ts`, `src/sidebar/chats-tab.ts`, `src/chat-import-ux.ts` | Yes | Warns on missing `diskKvSnapshot` (Layer 4); cross-OS import quality depends on export machine, not OS branch. | `tests/chat-bundle-fidelity.test.ts`, `tests/chats-tab-fidelity.test.ts` |
| Transcript export/import fidelity | `tests/transcripts-export-import-fidelity.test.ts` | Yes (uses temp dirs) | Fixtures tagged `sourceOS: "linux"`. | Same |

---

## 7. Chat transcript import/export and Cursor chat state locations

### 7.1 On-disk layout (per OS)

| Location | Darwin path | Linux path | Code |
|----------|-------------|------------|------|
| Cursor User | `~/Library/Application Support/Cursor/User/` | `$XDG_CONFIG_HOME/Cursor/User` or `~/.config/Cursor/User/` | `paths.ts`, Python `cursor_chat_io_common.py` `cursor_config_root()` |
| Global DB | `<cursorUser>/globalStorage/state.vscdb` | Same relative | `paths.ts` `globalStateVscdbPathsFromRoots`, `chat-import-verify.ts` |
| Workspace DB | `<cursorUser>/workspaceStorage/<id>/state.vscdb` | Same | `chat-workspace-context.ts` `stateDbPathForWorkspaceStorageId` |
| Chats | `~/.cursor/chats/<workspace-key>/<composerId>/store.db` | Same | `transcripts-cursor-paths.ts`, `chat-id-sync.ts` |
| Projects / transcripts | `~/.cursor/projects/...` | Same | `chat-workspace-context.ts` `folderToProjectKey` |
| Import activation | `~/.cursor/import-activation/pending.json`, `result.json` | Same | `chat-import-activate.ts`, `chat-import-activate-watcher.ts` |
| Sidebar pending writeback | `~/.cursor/import-activation/sidebar-pending/` | Same | `chat-import-sidebar-writeback.ts` |

### 7.2 TypeScript chat pipeline

| Item | Files | Darwin? | Gaps | Tests |
|------|-------|---------|------|-------|
| Bundle build/restore | `src/chat-persistence.ts`, `src/chat-persistence-restore.ts` | Yes | Layer 4 `cursorDiskKV` via `chat-disk-kv-export.ts`; protobuf/native JSON paths in persistence layer. | `tests/chat-persistence.test.ts`, `tests/chat-import-v2.test.ts` |
| SQLite access | `src/transcripts-sqlite.ts`: `querySqliteRowsImpl`, Python/sqlite3 CLI fallback; win32 adds `py -3` | Yes — `python3`/`python` on Mac | Requires Python 3 + sqlite3 on PATH (or sqlite3 CLI `-safe` probe in `os-runtime.ts`). | `tests/sqlite-unchecked-runner.ts`, transcript sqlite tests |
| Python transport (optional) | `src/chat-transport-scripts.ts`, bundled `resources/transport-chat/scripts/*.py` | Yes — scripts use `cursor_config_root()` with Darwin branch | **Linux-centric docs**: `docs/chat-import-activate.md` step 3 lists Linux `CURSOR_CLI`/AppImage before generic `cursor`/`code`. `transport_chat.py` `cursor_running()` uses `pgrep -x cursor` and `pgrep -f cursor.AppImage` (AppImage is Linux). | `tests/chat-transport-scripts.test.ts`, `tests/transport-chat-path-isolation.test.ts` |
| IDE activation (default) | `src/chat-import-activate.ts`: `composer.createNew`, `composer.openComposer`; `skipPythonBridge` default true in extension flows | Yes | Python bridge optional; extension path is OS-neutral. | `tests/chat-import-activate.test.ts` |
| Gist/batch import | `src/import-gist-chat.ts`, `src/import-gist-transcripts.ts` | Yes | | `tests/chat-gist-export-import.test.ts` |
| Workspace identifier `_sep` | `chat-workspace-context.ts`, `transcripts-import-sidebar.ts` — `_sep: 47` except win32 | Yes (47) | Windows uses 1; macOS uses Unix sep in serialized composer metadata. | `tests/chat-workspace-context.test.ts` |

---

## 8. File paths and sync roots (summary)

See §1. Additional helpers:

| Item | Files | Darwin? | Tests |
|------|-------|---------|-------|
| Nightly Cursor path variant | `paths.ts` `globalStateVscdbPathsFromRoots`, `workspaceStorageRootsFromCursorUser` (regex `Cursor` → `Cursor Nightly`) | Yes | Rare on macOS; logic is string-based |
| User-facing labels | `paths.ts` `USER_LABEL_*` constants | Yes | `tests/chat-persistence-labels.test.ts`, AST guard |
| Recovery key default save | `src/e2e/recovery-key-save-uri.ts` `defaultRecoveryKeySavePath()` → `~/Downloads/` | Yes | Falls back to `$HOME/cursor-sync-recovery-key.txt` | (e2e command tests) |

---

## 9. File watching and scheduled sync

| Item | Files | Darwin? | Gaps | Tests |
|------|-------|---------|------|-------|
| Scheduled sync | `src/scheduler.ts`: `startScheduler`, `scheduledTick`, `determineSyncAction`; wired in `extension.ts` | Yes | **No chokidar** — timer-only (`setInterval` + jitter). Compares checksums on tick. | `tests/scheduler.test.ts` |
| App-storage scheduled path | `scheduler.ts` → `determineAppStorageSyncAction`, `executePushAppConfigs` / `executePullAppConfigs` | Yes | Skips Gist when app session active (`shouldSkipGistPushForAppSession`). | `tests/app-storage-staging25-scheduled-held.test.ts` |
| Activation pending watcher | `src/chat-import-activate-watcher.ts`: `vscode.workspace.createFileSystemWatcher` on `pending.json` | Yes | Watches `~/.cursor/import-activation/` (absolute path from roots). | `tests/chat-import-activate-watcher.test.ts` |
| Config restart scheduler | `extension.ts` `onDidChangeConfiguration` for `cursorSync.schedule` | Yes | | |

---

## 10. App-config / app-storage sync

| Item | Files | Darwin? | Gaps | Tests |
|------|-------|---------|------|-------|
| Orchestration | `src/app-configs.ts` (`fetchAppConfigs`, `executePushAppConfigs`, `executePullAppConfigs`, `determineAppStorageSyncAction`) | Yes | Heavy use of `resolveSyncRoots(nodePlatform(), context)` | Large suite: `tests/app-configs.test.ts`, push/pull safety, delete-only, journal replay |
| Local scan + disk probe | `src/app-config-local-scan.ts`, `src/app-config-disk-probe.ts`, `src/app-config-pull-files.ts` | Yes | `chmod` after pull on Unix (`app-config-pull-files.ts`); post-rename dev/ino check is Unix-oriented | `tests/app-config-push-pull-safety.test.ts` |
| Pull journal replay | `src/app-config-pull-journal.ts` — replay on activate (`extension.ts`) | Yes | | Journal tests in app-config suite |
| Baseline / declines / mass-delete guards | `src/app-storage-baseline.ts`, `app-storage-sync-declines.ts`, `app-storage-delete-guard.ts` | Yes | | Staging scenario tests |
| Extensions alignment | `src/app-config-extensions-align.ts` | Yes | | |

---

## 11. Keychain / secret storage (`vscode.SecretStorage`)

| Secret key | File | Darwin? |
|------------|------|---------|
| `cursorSync.githubPAT` | `src/auth.ts` | Yes (Keychain via VS Code) |
| `cursorSync.appSession` | `src/app-auth.ts` | Yes; timeouts for keyring prompt |
| `cursorSync.chatEncryption.password` | `src/chat-encryption-auth.ts` | Yes |
| `cursorSync.e2e.dek.<userId>.<version>` | `src/e2e/dek-storage.ts` | Yes |
| E2E keys cache | `src/e2e/keys-cache-store.ts` (globalState + secrets) | Yes |

Tests: `tests/chat-encryption-auth.test.ts`, `tests/app-logout-coordination.test.ts`, e2e gate/unlock tests.

---

## 12. SQLite `state.vscdb` handling

| Item | Files | Darwin? | Gaps | Tests |
|------|-------|---------|------|-------|
| Read/query | `src/transcripts-sqlite.ts` (Python guard + optional `sqlite3` CLI) | Yes | Locked DB retries; corruption avoidance (no `LIKE` prefix scans documented in AGENTS.md) | SQLite runner tests |
| Merge / import sidebar | `src/transcripts-import-sidebar.ts`, `src/chat-import-merge.ts` | Yes | | `tests/chat-import-merge.test.ts` |
| State reconciliation / landing zone | `src/state-reconciliation.ts`, `src/sync-engine.ts`, `src/sync-engine-ops.ts`, `src/landing-zone-fetcher.ts` | Yes | Shadow copies under extension storage / tmp | `tests/sync-engine-prepare-chat-sql.test.ts` |
| Sync manifest chat SQL | `src/sync-manifest.ts` | Yes | | |

---

## 13. E2E gates, analytics, transport-chat skill

| Item | Files | Darwin? | Linux-oriented notes | Tests |
|------|-------|---------|----------------------|-------|
| Encryption gate | `src/e2e/gate.ts`, `src/e2e/commands.ts`, sidebar E2E phase in `sidebar/sync-tab.ts` | Yes | Blocks sync when locked; app session required for R2 | `tests/e2e-gate-*.test.ts`, `tests/e2e-offline-unlock-gate.test.ts` |
| Gist plaintext guard | `src/e2e/gist-plaintext-guard.ts` | Yes | | |
| Analytics | `src/analytics.ts` — `/v1/telemetry`, respects `vscode.env.isTelemetryEnabled` | Yes | No platform field in events | (light coverage) |
| **Install transport-chat skill** | `src/install-skill-transport-chat.ts` `executeInstallSkillTransportChat` | **Blocked** — early return unless `nodePlatform() === "linux"` | **Explicit macOS gap**: error toast *"supported on Linux only"*; `chmod +x` on scripts is Unix-friendly but gate prevents install on darwin | `tests/install-skill-transport-chat.test.ts` (darwin case expects error) |
| Bundled skill resources | `resources/transport-chat/` (Python, shell tests, `reference.md` platform table includes macOS paths) | Scripts run on darwin if invoked manually | Skill install command is Linux-only; Python path parity exists in `cursor_chat_io_common.py` | Shell tests under `resources/transport-chat/scripts/` (developer/CI) |
| Sync debug platform line | `src/sync-debug.ts` includes `platform: nodePlatform()` in failure prompts | Yes | | `tests/sync-debug.test.ts` (darwin example) |

---

## 14. Extension entry (`extension.ts` / `package.json`)

| Concern | Location |
|---------|----------|
| Commands contributed | `package.json` `contributes.commands` (sync, chat, app login, E2E, transport skill) |
| Activation | `onStartupFinished`, `onView:cursorSync.sidebar`, `onUri` |
| Lifecycle | `activate`: URI auth, scheduler, sidebar webview, E2E gate refresh, activation watcher, pull journal replay; `deactivate`: stop scheduler, dispose watcher |
| Chat commands wired | `chat-persistence.ts`, `export-gist-chat.ts`, `import-gist-chat.ts`, `state-reconciliation.ts` |

---

## 15. Test coverage bias (Linux vs darwin)

| Observation | Impact on macOS parity |
|-------------|------------------------|
| Most app-storage / scheduler manifests in tests set `sourceOS: "linux"` | Cross-OS manifest handling is tested; path resolution on darwin is only explicit in `paths.test.ts` and install-skill darwin negative test |
| `sync-roots-data-loss.test.ts` focuses on **decoy `XDG_CONFIG_HOME`** vs real user-data-dir | Critical on Linux; on macOS the analogous bug would be wrong `Library/Application Support` vs `globalStorageUri` override — partially covered by `deriveCursorUserDirFromGlobalStorage` test |
| No automated test sets `platform: "darwin"` for app-config push/pull integration | Risk: subtle path/fs permission differences (APFS, case-insensitivity) untested |
| `transport_chat.py` AppImage / `pgrep` | Linux packaging assumptions; on macOS `pgrep -x cursor` may still work for native Cursor |

---

## 16. Prioritized macOS parity gaps (from this inventory)

1. **`executeInstallSkillTransportChat` Linux-only gate** (`install-skill-transport-chat.ts`) — blocks shipping updated `~/.cursor/skills/transport-chat` on macOS from the extension UI.
2. **Documentation / UX** still lists Linux AppImage/`CURSOR_CLI` first in `docs/chat-import-activate.md` and bundled transport docs — macOS `cursor` CLI parity not called out at same level.
3. **`transport_chat.py` `cursor_running()`** — AppImage-specific probe; macOS may need `.app` / `Cursor` process name checks if scripts are used headless.
4. **Integration test gap** — few end-to-end tests run with `resolveSyncRoots("darwin", …)` under app-storage scheduler and pull journal replay.
5. **Python/sqlite3 dependencies** — same on macOS, but not documented in README as macOS setup steps (Homebrew python, Xcode CLI sqlite3).

Non-gaps (already darwin-ready): `paths.ts` macOS roots, Python `cursor_config_root()` Darwin branch, Gist/R2 logical keys, SecretStorage, URI OAuth flow, scheduler checksum logic, chat disk paths under `~/.cursor`, win32-specific branches excluded from macOS.

---

## 17. Quick file index (platform-touched `src/`)

- `paths.ts`, `sync-roots.ts`, `os-runtime.ts`
- `push.ts`, `pull.ts`, `scheduler.ts`, `packaging.ts`
- `app-auth.ts`, `auth.ts`, `app-r2-storage.ts`, `app-configs.ts`, `app-config-local-scan.ts`, `app-config-disk-probe.ts`
- `chat-persistence.ts`, `chat-persistence-restore.ts`, `chat-import-activate.ts`, `chat-import-activate-watcher.ts`, `chat-transport-scripts.ts`, `chat-workspace-context.ts`, `transcripts-sqlite.ts`
- `install-skill-transport-chat.ts` (**Linux gate**)
- `sync-debug.ts`, `analytics.ts`, `e2e/gate.ts`, `e2e/recovery-key-save-uri.ts`
- Bundled: `resources/transport-chat/scripts/cursor_chat_io_common.py`, `transport_chat.py`, `cursor_composer_bridge.py`

---

*End of draft inventory.*