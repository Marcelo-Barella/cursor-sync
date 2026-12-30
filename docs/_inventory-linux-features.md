# Linux feature inventory (cursor-sync)

Work-in-progress input for `platform-parity-windows.md`. Describes user-facing behavior and platform-sensitive code paths as implemented today (branch `0.9.0-staging.14`). **Reference platform for this doc:** Linux (primary dev/CI assumptions); Windows gaps called out explicitly.

---

## 1. Executive map

| Area | User-visible surface | Primary modules | Linux path assumptions |
|------|----------------------|-----------------|------------------------|
| Settings / keybindings / snippets / extensions list / VSIX / skills / rules | Gist push-pull, app R2 push-pull, sidebar Sync tab | `paths.ts`, `push.ts`, `pull.ts`, `app-configs.ts`, `app-config-local-scan.ts` | `~/.config/Cursor/User`, `~/.cursor` |
| Sync filters (`enabledPaths`, `excludeGlobs`) | Settings UI + VS Code settings | `paths.ts`, `package.json` configuration | Logical sync keys use `/` (not OS sep) |
| GitHub Gist sync | Commands + scheduler when no app session | `gist.ts`, `auth.ts`, `scheduler.ts` | None (HTTP) |
| App storage (R2) | Login + Push/Pull app configs + scheduler | `app-auth.ts`, `app-r2-storage.ts`, `app-configs.ts` | Object keys use `/`; local files use OS paths |
| Sign-in / OTC / logout | Sidebar Account + commands | `app-auth.ts`, `app-session-coordination.ts` | URI handler `cursor://` / `vscode://` |
| Sidebar (Sync / Chats / Settings) | Activity bar webview | `src/sidebar/*`, `resources/sidebar/webview.js` | Chats: md5 workspace key; bundles under `/tmp` |
| Chat fidelity (“comparison”) in Chats tab | Import rows + live progress | `chat-bundle-fidelity.ts`, `sidebar/chats-tab.ts`, `webview.js` | Fidelity is schema/tool-bubble metadata, not a diff UI |
| Chat / transcript import-export | Many commands + composer editor actions | `chat-persistence*.ts`, `transcripts*.ts`, `export-gist-chat.ts` | `state.vscdb`, `~/.cursor/chats`, `~/.cursor/projects` |
| Native chat JSON / SQLite | Import merge, disk KV | `chat-import-merge.ts`, `transcripts-sqlite.ts`, Python scripts | Subprocess: `python3`, `sqlite3` |
| State reconciliation | Prepare / finalize commands | `state-reconciliation.ts`, `sync-engine.ts` | Requires quitting Cursor (file locks) |
| Landing-zone sync engine | `prepareSyncFromLandingZone` | `sync-engine.ts`, `sync-manifest.ts`, `landing-zone-fetcher.ts` | Shadow copies under extension `globalStorage` |
| Scheduled sync | No UI timer detail; history in sidebar | `scheduler.ts`, `extension.ts` | Interval + jitter; skips when latched |
| File watching | Import activation only | `chat-import-activate-watcher.ts` | Watches `~/.cursor/import-activation/pending.json` |
| Subprocess allowlist | Chat restore, SQLite, skill install | `os-runtime.ts`, `transcripts-sqlite.ts` | `chmod` used on Linux skill install only |
| Install skill transport-chat | Command (Linux-gated) | `install-skill-transport-chat.ts` | **Linux-only** by explicit guard |
| E2E encrypted sync | Sidebar + palette | `src/e2e/*` | `recovery-key-save-uri.ts` uses `resolveEffectiveUserHome` |

---

## 2. User data directories and `state.vscdb` (per OS)

### 2.1 Sync roots (`src/paths.ts`, `src/sync-roots.ts`)

| OS | `cursorUser` (Cursor User config) | `dotCursor` |
|----|-----------------------------------|-------------|
| **linux** | `$XDG_CONFIG_HOME/Cursor/User` or `~/.config/Cursor/User` | `~/.cursor` (or `CURSOR_DOT_DIR`) |
| **darwin** | `~/Library/Application Support/Cursor/User` | `~/.cursor` |
| **win32** | `%APPDATA%\Cursor\User` (fallback `%USERPROFILE%\AppData\Roaming`) | `%USERPROFILE%\.cursor` |

**Resolution order:** If `ExtensionContext.globalStorageUri` is under `.../User/globalStorage/<publisher>.<ext>`, `cursorUser` is derived from that path; `dotCursor` still uses env/default unless `CURSOR_DOT_DIR` is set.

**Effective home:** `resolveEffectiveUserHome()` — `HOME` on non-Windows, `USERPROFILE` on Windows, else `os.homedir()`.

### 2.2 SQLite / VS Code state DB locations

| Store | Linux typical path | Notes |
|-------|-------------------|--------|
| Global UI state | `~/.config/Cursor/User/globalStorage/state.vscdb` | Primary for `composer.composerHeaders`, global `cursorDiskKV` |
| Workspace state | `~/.config/Cursor/User/workspaceStorage/<id>/state.vscdb` | Per-workspace; `workspace.json` maps folder URI → id |
| Cursor Nightly | Same paths with `Cursor Nightly` instead of `Cursor` | `globalStateVscdbPathsFromRoots` / `workspaceStorageRootsFromCursorUser` |
| Chat store | `~/.cursor/chats/<md5(workspaceFolder)>/<conversationId>/store.db` | `transcripts-cursor-paths.ts`, `chat-workspace-context.ts` |
| Agent transcripts | `~/.cursor/projects/<project-key>/agent-transcripts/...` | `transcripts-discovery.ts` |
| Import activation staging | `~/.cursor/import-activation/pending.json`, `result.json` | `chat-import-activate.ts` |
| Sidebar write-back queue | `~/.cursor/import-activation/sidebar-pending/` | `chat-import-sidebar-writeback.ts` |
| Pending state reconciliation | `<extensionGlobalStorage>/state-reconciliation/` | Not under `~/.cursor`; extension-private |
| Discovered chat bundles | `/tmp/chat-transport-*.json` + `<globalStorage>/chat-bundles/*.json` | `sidebar/bundle-discovery.ts`, `systemTmpDir()` |

### 2.3 User-facing path labels (AST guard)

`USER_LABEL_DOT_CURSOR`, `USER_LABEL_DOT_CURSOR_PROJECTS`, `USER_LABEL_DOT_CURSOR_CHATS`, `USER_LABEL_HOME_TILDE_PREFIX` in `paths.ts` — used in errors/docs strings, not for resolution.

---

## 3. Settings sync (Gist + app storage)

### 3.1 What gets synced

**Default `cursorSync.enabledPaths`** (`package.json` + `getDefaultEnabledPaths()`):

- Under **cursor-user/**: `settings.json`, `keybindings.json`, `snippets/**`, `extensions.json`, `vsix/**`
- Under **dot-cursor/**: `skills/**`, `commands/**/*.md`, `rules/*.mdc`

**Always excluded:** denylist dirs/files/globs in `paths.ts` (`extensions`, `logs`, `*.db`, cookies, caches, etc.). `skills-cursor/**` excluded from dot-cursor sync (built-in skills).

**Extensions:** On push, `extensions.ts` generates `extensions.json` from installed extensions. On pull, optional `cursorSync.syncExtensions.autoInstall` / `autoUninstall`.

### 3.2 Filters

| Setting | Behavior | Files |
|---------|----------|-------|
| `cursorSync.enabledPaths` | Splits globs into `cursorUserGlobs` vs `dotCursorGlobs` | `getSyncEnumerationConfig()` in `paths.ts` |
| `cursorSync.excludeGlobs` | Additional minimatch exclusions on relative path within each root | `enumerateSyncFiles`, `isSyncKeyExcludedByConfig` |
| `cursorSync.maxFileSizeKB` | Skip files over limit (VSIX cap 50 MB separate) | `collectFiles()` |

App storage push/pull reuses the same enumeration config via `app-config-local-scan.ts` and `app-config-disk-probe.ts` (plus symlink / unreadable probing).

### 3.3 Gist path

- Manifest `sourceOS`: `win32` \| `darwin` \| `linux` from `nodePlatform()` (`packaging.ts`).
- Gist file names: sync keys with `/` → `--` (`syncKeyToGistFileName`).
- Sync state, history: extension `globalStorage` (`diagnostics.ts`).
- Encrypted gist: `src/e2e/gist-bundle.ts`, `gist-read.ts`, gate in `e2e/gate.ts`.

### 3.4 R2 / app storage path

- Credentials: `POST` via `app-r2-storage.ts` (`/v1/storage/credentials` pattern through `app-api-http.ts`).
- Object keys: `buildScopedObjectKey(prefix, syncKey)` — POSIX `/` segments, `..` rejected.
- When `hasAppSession`, `push.ts` / `pull.ts` delegate to `executePushAppConfigs` / `executePullAppConfigs` instead of gist.
- Scheduler: `determineAppStorageSyncAction` vs `determineSyncAction` (`scheduler.ts`).

### 3.5 Line endings

- **No dedicated CRLF/LF normalizer** in sync pipeline.
- Push: read file bytes → UTF-8 string if valid UTF-8 else base64 (`packaging.ts`); checksum is over raw bytes.
- Pull: write `Buffer` from gist content (`pull.ts`); preserves remote bytes.
- JSON artifacts (manifests, sidebar metadata) typically written with `JSON.stringify(..., null, 2)` (LF).
- Cross-OS settings sync may therefore carry CRLF on Windows-origin files unchanged.

### 3.6 Symlinks (app storage)

- Gist enumeration **skips** symlink files (`walkDirectory` / `collectFiles`).
- App storage: tracks symlink keys separately (`listSymlinkSyncKeysUnderRoots`, `app-config-sync-path-safety.ts`); pull can restore symlinks (`app-config-pull-files.ts`); refuses unsafe symlink mkdir paths.

---

## 4. Sign-in, OTC handoff, logout

| Command | ID | Module |
|---------|-----|--------|
| Log in to Cursor Sync | `cursorSync.loginToApp` | `app-auth.ts` `executeLoginToCursorSync` |
| Enter Login Code | `cursorSync.enterAppAuthCode` | `executeEnterAppAuthCode` |
| Log out of Cursor Sync Storage | `cursorSync.app.logout` | `executeLogoutAppSession` |

**Flow highlights:**

- Browser opens website (`getAppWebsiteUrl` / `config/urls.ts`); **one-time code** pasted in extension (no token in callback URL).
- OAuth-style redirect: `registerAppAuthUriHandler`, `verifyAndConsumeAuthHandoff`, persisted handoff in `globalState` (`PENDING_AUTH_HANDOFF_STATE_KEY`).
- Redirect URI normalization: `cursor://` and `vscode://` schemes (`app-auth.ts`).
- Session in `SecretStorage` (`APP_SESSION_SECRET`); fallback in-memory session if SecretStorage times out.
- Logout coordination: `app-session-coordination.ts` (blocks scheduled sync while logging out).
- Sidebar account section: `sidebar/sync-tab.ts` `renderAccountSection`.

---

## 5. Sidebar webview (Sync / Chats / Settings)

| Tab | Features | Key files |
|-----|----------|-----------|
| **Sync** | Status, Sync Now, push/pull/export/import, E2E phase buttons, history | `sync-tab.ts`, `sync-tab-state.ts`, `html.ts`, `webview.js` |
| **Chats** | Recent conversations, import history, bundle discovery, fidelity badges, re-activate | `chats-tab.ts`, `import-history.ts`, `bundle-discovery.ts` |
| **Settings** | enabledPaths UI subset, schedule, chat import paths, appearance | `settings-tab.ts` |

**“Chat comparison” / fidelity (not a side-by-side diff UI):**

- After import, `publishImportFidelitySummary` emits progress with `ChatBundleFidelitySummary` (schema version, diskKv row count, tool bubble count, `textOnlyLayer4`).
- Chats tab / `webview.js` shows **text-only L4** warning styling (`fidelity-warn`).
- Logic: `chat-bundle-fidelity.ts`, tests `chats-tab-fidelity.test.ts`.

**Theme:** `cursorSync.appearance.theme`, `sidebar-theme-controller.ts`.

---

## 6. Chat & transcript features

### 6.1 Commands (see §12 for full package.json list)

Representative groups:

- **Bundles (local):** save/load/import/export chat bundle, export current from composer editor.
- **Gist:** export/import chat, export current to gist, chat encryption password.
- **Transcripts:** export/import agent transcripts (opt-in `cursorSync.transcripts.enabled`).
- **Activation:** import bundle activate, verify chat import.
- **Deprecated palette stubs:** refresh/open/reveal imported transcript → redirect message to Chats tab.

### 6.2 Data flow (Linux-oriented paths)

1. **Export:** `chat-persistence.ts` `buildChatBundle` — store.db, transcripts, sidebar from `state.vscdb`, optional diskKv from global DB.
2. **Disk import (Python):** `chat-transport-scripts.ts` → bundled `resources/transport-chat/scripts/cursor_chat_io*.py`.
3. **Restore orchestration:** `chat-persistence-restore.ts` — phases A/B, fidelity summary, activation.
4. **Transcript bundles v2:** `transcript-bundle.ts`, `transcripts-export.ts`, `transcripts-import-execute.ts`, sidebar merge via `transcripts-import-sidebar.ts`.
5. **Workspace binding:** `chat-workspace-context.ts` — md5 chats key, `folderToProjectKey` (forward slashes), `workspaceIdentifier.uri._sep` **47 on Linux**, **1 on win32**.

### 6.3 `workspaceIdentifier` platform bit

Used in sidebar metadata and partial state for Composer:

```typescript
// chat-workspace-context.ts, transcripts-import-sidebar.ts
_sep: isWin32Platform() ? 1 : 47
```

Linux tests expect `_sep === 47` (`chat-workspace-context.test.ts`).

### 6.4 Native chat JSON

- `types.ts` manifest `sourceOS` triplet.
- AGENTS.md references `src/native-chat-json/` and v0.8+ native format; **that directory is not present on this branch** — transport still centers on `ChatBundle` / gist kinds and SQLite/protobuf hydration paths in `chat-import-merge.ts`, `chat-partial-state.ts`.

### 6.5 Chat-related settings (machine-scoped)

| Setting | Purpose |
|---------|---------|
| `cursorSync.chatImport.pythonPath` | Absolute or basename Python; registered in `os-runtime` allowlist |
| `cursorSync.chatImport.transportChatScriptDir` | User-global override for Python scripts |
| `cursorSync.chatImport.activateDefault` / `activateStrict` / `bridgeWaitResultSeconds` / `pingServer` | Phase B activation |
| `cursorSync.chatGist.encrypt` | Argon2id + AES-GCM for gist chat files |
| `cursorSync.transcripts.*` | Transcript export/import behavior |

---

## 7. File watching and scheduled sync

### 7.1 Watchers

| Watcher | Path | Trigger |
|---------|------|---------|
| Import activation | `~/.cursor/import-activation/pending.json` (glob) | `chat-import-activate-watcher.ts` — debounced `processPendingActivation` |
| Config | `cursorSync.schedule` | Restart scheduler (`extension.ts`) |
| Sidebar theme | Color theme / `cursorSync.appearance.theme` | `sidebar-theme-controller.ts` |

**No** filesystem watcher on settings trees for auto-push; sync is scheduler- or command-driven.

### 7.2 Scheduler (`scheduler.ts`)

- `cursorSync.schedule.enabled` (default true), `intervalMin` (min 5).
- Initial **jitter** 0–60s, then `setInterval`.
- Tick: skip if `syncOperationActive`, logging out, or no credentials.
- App session → `determineAppStorageSyncAction`; else gist `determineSyncAction` (no auth prompt on scheduled).
- Actions: none, pull, push, pull-push, conflict, baseline_refresh, errors.
- Gist push skipped when app session active (`shouldSkipGistPushForAppSession`).

### 7.3 Sync engine operation latch

- `sync-operation.ts`: in-process mutex; stale recovery 10 minutes.
- Used by push, pull, Sync Now.

---

## 8. Subprocess and SQLite

### 8.1 Allowlist (`os-runtime.ts`)

Commands: `python3`, `python`, `py`, `sqlite3`, `chmod`.

- **PATH resolution:** Windows uses `PATHEXT`; strips `.exe` from basename.
- **Absolute Python:** only if listed in `cursorSync.chatImport.pythonPath` and registered via `registerConfiguredAbsolutePythonPath`.
- **Env scrubbing:** `PATH`, `LANG`, `TMPDIR` / `TEMP`, `SystemRoot`, etc.; transport chat adds `HOME`, `XDG_*`, `CURSOR_DOT_DIR`, `USERPROFILE`, `APPDATA`.

### 8.2 Python discovery

| Code path | Linux candidates | Windows extra |
|-----------|------------------|---------------|
| `transcripts-sqlite.ts` `probePythonInterpreter` | `python3`, `python` | `py -3` |
| `chat-persistence-restore.ts` `ensurePythonReady` | `python3`, `python` only | **No `py -3` probe** (parity gap) |

Default spawn label in `spawnPython3Capture`: command `python3`.

### 8.3 SQLite CLI

- Prefers `sqlite3 -safe` when supported; falls back without `-safe` (logged residual risk).
- On failure / missing CLI: Python embed scripts in `transcripts-sqlite.ts` (`SQLITE_PYTHON_*` constants).
- Busy/locked DB: retries, timeouts (`SQLITE_SUBPROCESS_TIMEOUT_MS`, `FILE_ACCESS_TIMEOUT_MS`); user-facing “database may be locked” warnings.

### 8.4 `chmod`

- `install-skill-transport-chat.ts`: `chmod +x` on `*.sh` / `*.py` in installed skill (Linux install path only).
- `app-config-pull-files.ts`: `fs.chmod` on rollback/restore (Unix mode bits; limited semantics on Windows).

### 8.5 Command-not-found detection

`isCommandMissingError` in `transcripts-sqlite.ts`: ENOENT, “not recognized” (Windows), exit 9009 (`sqlite-helpers.test.ts`).

---

## 9. State reconciliation & sync engine

| Command | Role |
|---------|------|
| `cursorSync.prepareStateReconciliation` | Read `chats.json` manifest → shadow-copy `state.vscdb` + store replacements → pending bundle |
| `cursorSync.finalizeStateReconciliation` | Replace live DBs from shadow (after full Cursor quit) |
| `cursorSync.prepareSyncFromLandingZone` | `SyncEngine.prepare` from folder containing `sync-manifest.json` |

**Shared concerns:**

- `copyStateDbTriple` copies main + WAL + SHM (`sync-engine-ops.ts`).
- File lock errors surfaced explicitly (`state-reconciliation.ts`, `sync-engine.ts`).
- Golden store template hydration: `store-template-hydrate.ts`, `resources/golden-chat-store.template.db`.

---

## 10. `install-skill-transport-chat` (Linux-only)

| Aspect | Detail |
|--------|--------|
| Command | `cursorSync.installSkillTransportChat` |
| Guard | `nodePlatform() !== "linux"` → error toast |
| Target | `~/.cursor/skills/transport-chat` |
| Source | `resources/transport-chat` in VSIX |
| Post-install | `chmod` on scripts |

**Docs drift:** `README.md` states the install command was removed in v0.7.0; `package.json` and `extension.ts` still register it (Linux-only).

Bundled scripts are also resolved at runtime without installing the skill (`chat-transport-scripts.ts`).

---

## 11. Platform-sensitive code index (`src/`)

| Symbol / pattern | File | Notes |
|------------------|------|-------|
| `resolveSyncRoots`, `defaultSyncRoots`, `resolveEffectiveUserHome` | `paths.ts` | win32/darwin/linux branches |
| `globalStateVscdbPathsFromRoots`, Nightly regex | `paths.ts` | Accepts `/` or `\` in regex |
| `nodePlatform`, `isWin32Platform`, `resolveOnPath` PATHEXT | `os-runtime.ts` | |
| `isWin32Platform` → `_sep` | `chat-workspace-context.ts`, `transcripts-import-sidebar.ts` | |
| `py -3` probe | `transcripts-sqlite.ts` | win32 only |
| Linux-only skill | `install-skill-transport-chat.ts` | |
| `sourceOS` in manifest | `packaging.ts`, `types.ts` | |
| `deviceIdentitySalt` | `os-runtime.ts` | `hostname:username` |
| `systemTmpDir` | `os-runtime.ts` | bundle discovery |
| Path sep in sync keys | `paths.ts` | Always `/` in keys; `path.join` for abs paths |
| Symlink policy | `app-config-*.ts` | App storage only |
| `folderPathFromWorkspaceUri` | `chat-workspace-context.ts` | `file://` decoding via URL (POSIX pathname on Linux) |

### 11.1 Tests with explicit platform assumptions

| Test file | Assumption |
|-----------|------------|
| `paths.test.ts` | win32/darwin/linux root resolution |
| `install-skill-transport-chat.test.ts` | Linux success; darwin rejected |
| `chat-workspace-context.test.ts` | `_sep` from `process.platform` |
| `os-runtime-subprocess.test.ts` | `chmod` in allowlist; transport env |
| `sqlite-unchecked-runner.ts`, `transcripts-sqlite.ts` | `py -3` on win32 |
| `sync-roots-context.test.ts`, `sync-roots-data-loss.test.ts` | `resolveSyncRoots("linux", ...)` |
| Most app-config / transcript fixtures | `sourceOS: "linux"` |
| `hardcoded-sync-paths.test.ts` | Ban hardcoded `/home`, `C:\Users`, etc. |
| `sync-path-ast-guard.ts` | Bundle + TS AST home-path guard |

---

## 12. Commands contributed (`package.json`)

All commands under `contributes.commands` (titles abbreviated):

| ID | Title |
|----|-------|
| `cursorSync.syncNow` | Sync Now |
| `cursorSync.configureGithub` | Configure GitHub |
| `cursorSync.loginToApp` | Log in to Cursor Sync |
| `cursorSync.enterAppAuthCode` | Enter Login Code |
| `cursorSync.app.logout` | Log out of Cursor Sync Storage |
| `cursorSync.pullAppConfigs` | Pull App Configs |
| `cursorSync.pushAppConfigs` | Push App Configs |
| `cursorSync.push` | Push Now |
| `cursorSync.pull` | Pull Now |
| `cursorSync.showStatus` | Show Status |
| `cursorSync.resolveConflicts` | Resolve Conflicts |
| `cursorSync.reset` | Reset Extension State |
| `cursorSync.e2e.unlock` | Unlock Encrypted Sync |
| `cursorSync.e2e.lock` | Lock Encrypted Sync |
| `cursorSync.e2e.changePassphrase` | Change Sync Passphrase |
| `cursorSync.e2e.rotateRecoveryKey` | Rotate Recovery Key |
| `cursorSync.e2e.recheckEmail` | Re-check Email Verification |
| `cursorSync.e2e.retryKeys` | Retry Encryption Key Status |
| `cursorSync.export` | Export Settings to Private Gist |
| `cursorSync.import` | Import Settings from Private Gist |
| `cursorSync.exportTranscripts` | Export Agent Transcripts to Private Gist |
| `cursorSync.importTranscripts` | Import Agent Transcripts from Private Gist |
| `cursorSync.saveChatLocal` | Save Chat Locally |
| `cursorSync.loadChatLocal` | Load Chat from Local Bundle |
| `cursorSync.importChatBundle` | Import Chat Bundle |
| `cursorSync.exportChatBundle` | Export Chat Bundle |
| `cursorSync.exportCurrentChatBundle` | Export into Bundle (composer) |
| `cursorSync.exportCurrentChatBundleToGist` | Export into Bundle (GIST) |
| `cursorSync.importChatBundleActivate` | Import Chat Bundle (Activate) |
| `cursorSync.verifyChatImport` | Verify Chat Import |
| `cursorSync.exportChatToGist` | Export Chat to Private Gist |
| `cursorSync.importChatFromGist` | Import Chat from Private Gist |
| `cursorSync.setChatEncryptionPassword` | Set Chat Encryption Password |
| `cursorSync.refreshImportedTranscripts` | Refresh Imported Transcripts (Deprecated) |
| `cursorSync.openImportedTranscript` | Open Imported Transcript (Deprecated) |
| `cursorSync.revealImportedTranscriptInExplorer` | Reveal Imported Transcript (Deprecated) |
| `cursorSync.importTranscriptsFromGist` | Import Transcripts from Gist URL |
| `cursorSync.prepareStateReconciliation` | Prepare State Reconciliation (chats.json) |
| `cursorSync.finalizeStateReconciliation` | Finalize Pending State Reconciliation |
| `cursorSync.prepareSyncFromLandingZone` | Prepare Sync from Landing Zone |
| `cursorSync.installSkillTransportChat` | Install Skill - Transport Chat |

**Menus:** `onUri` activation; composer editor commands when `resourceScheme == cursor.composer`.

---

## 13. `resources/transport-chat`

Bundled Python tooling (used by extension even when skill not installed):

- `scripts/cursor_chat_io.py`, `cursor_chat_io_import.py`, `cursor_composer_bridge.py`, etc.
- Shell tests: `test_import_roundtrip.sh`, `build_golden_store.sh` (Linux-oriented).
- `reference.md`: documents Windows `%APPDATA%` paths for human readers.

---

## 14. Known Windows gaps (code comments, tests, baselines)

| Gap | Evidence |
|-----|----------|
| **Install skill Linux-only** | `install-skill-transport-chat.ts` user-facing error; tests expect darwin rejection |
| **`ensurePythonReady` lacks `py -3`** | Unlike `probePythonInterpreter` in `transcripts-sqlite.ts` |
| **CI/local test baseline on Windows** | `test-windows-baseline.txt`: **72 failing / 855 tests** — heavy failures in transcript fidelity, chat persistence, gist import, app-config safety, workspace context/label, sqlite script safety, sync-roots context |
| **`folderPathFromWorkspaceUri`** | Uses `URL.pathname` (leading slash on Windows file URLs) — `chat-workspace-context.test.ts` failures on Windows |
| **`chat-workspace-label` / tilde paths** | Tests assume POSIX home layout |
| **sqlite `-safe` flag** | May be absent on some Windows sqlite3 builds → fallback path |
| **File locking on `state.vscdb`** | Same on all OSes; message says quit “all windows” |
| **README vs code** | README: install-skill removed; code: still present, Linux-only |
| **AGENTS.md native-chat-json** | Documents module not in tree on this branch |
| **Golden template / parity** | `chat-persistence-restore.ts`: error if `storeSnapshot` present but `store.db` not written (“import parity”) |

---

## 15. Feature → file checklist (quick reference)

| Feature | Files |
|---------|--------|
| Sync enumeration & filters | `paths.ts`, `package.json` |
| Gist push/pull | `push.ts`, `pull.ts`, `gist.ts`, `auth.ts`, `conflicts.ts`, `rollback.ts` |
| App R2 push/pull | `app-configs.ts`, `app-r2-storage.ts`, `app-config-pull-files.ts`, `app-config-reconcile.ts` |
| Scheduler | `scheduler.ts`, `extension.ts` |
| Sync latch | `sync-operation.ts` |
| Debug failures | `sync-debug.ts` |
| Sidebar UI | `sidebar/index.ts`, `html.ts`, `sync-tab.ts`, `chats-tab.ts`, `settings-tab.ts`, `resources/sidebar/webview.js` |
| App auth | `app-auth.ts`, `config/urls.ts`, `app-api-http.ts` |
| Chat export/import | `chat-persistence.ts`, `chat-persistence-restore.ts`, `chat-import-ux.ts`, `export-gist-chat.ts`, `import-gist-chat.ts` |
| Fidelity UX | `chat-bundle-fidelity.ts`, `sidebar/chats-tab.ts` |
| Transcripts | `transcripts.ts`, `transcripts-export.ts`, `transcripts-import-plan.ts`, `transcripts-import-execute.ts`, `import-gist-transcripts.ts` |
| SQLite subprocess | `transcripts-sqlite.ts`, `sqlite-script-safety.ts`, `os-runtime.ts` |
| Python transport | `chat-transport-scripts.ts`, `resources/transport-chat/scripts/*` |
| Activation | `chat-import-activate.ts`, `chat-import-activate-watcher.ts` |
| State recon | `state-reconciliation.ts`, `sync-engine.ts`, `sync-engine-ops.ts`, `chats-manifest.ts` |
| E2E crypto | `src/e2e/*` |
| Extensions list | `extensions.ts` |

---

*Generated for Windows parity work; do not treat as user-facing documentation.*