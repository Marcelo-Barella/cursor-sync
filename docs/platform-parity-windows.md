# Windows platform parity (cursor-sync extension)

Reference: branch `cursor/windows-platform-parity-47b5` on Windows VM (Node 20, Python 3.12, VS Code 1.151.1 sideload). Linux behavior must remain unchanged.

## Feature matrix

| Feature | Linux (reference) | Windows (before) | Windows (after) | Notes / evidence |
|--------|-------------------|------------------|-----------------|------------------|
| Sync roots (`cursorUser`, `.cursor`) | `~/.config/Cursor/User`, `~/.cursor` | Logic in `paths.ts` for `%APPDATA%\\Cursor\\User` | Same + `USERPROFILE` home, `CURSOR_DOT_DIR`, derived from `globalStorageUri` | `tests/paths.test.ts`, `tests/sync-roots-context.test.ts` (win32 timeout 30s) |
| Settings / keybindings / snippets / extensions.json / VSIX | Gist + app R2 via `enabledPaths` | Same code paths | Enumeration uses `/` sync keys; OS paths via `path.join` | `enumerateSyncFiles` passes on Windows |
| Workspace sync filters | `enabledPaths`, `excludeGlobs` | Same | Same | `minimatch` on relative POSIX keys |
| Gist storage | HTTP; file names `--` for `/` | Same | Same | |
| App storage (R2) | Credentials via app API | Same | Pull journal skips `fsync` on win32 (EPERM) | `src/app-config-pull-journal.ts`; replay stress test still open |
| Sign-in / OTC / `onUri` | Browser + one-time code | Cold-start callback lost handoff | Persisted handoff replay on callback | `src/app-auth.ts`, `tests/app-auth.test.ts`; real VS Code `vscode://` cold start (auth sub-agent) |
| Logout | API + SecretStorage | Same | Same | Tested on sideloaded VS Code |
| Chats sidebar / fidelity | Schema/tool bubble metadata | Path/URI bugs | `fileURLToPath` for `workspace.json`; VS Code `uri.path` `/C:/...` on win32 | `tests/chat-workspace-context.test.ts` |
| Chat import/export (native JSON) | SQLite + Python scripts | URI/home/python launcher gaps | Python `effective_home` matches TS; `py -3`; `PYTHONUTF8=1` | `tests/windows-chat-platform.test.ts` |
| Chat transcripts | Bundles + store.db | Temp `HOME` isolation | `tests/temp-home-env.ts`, `useTempHomeEnv` | `tests/transcripts-export-import-fidelity.test.ts` pass |
| `state.vscdb` / live DB copy | Shadow copy while locked | Unclear | `copyStateDbTriple` with held writer (platform test) | `tests/windows-chat-platform.test.ts` |
| Display paths in pickers | `~/proj` style | `~\proj` | `~/` + forward slashes under home | `src/chat-workspace-label.ts` |
| Scheduled sync | Interval + jitter | Same | Same | `tests/scheduler.test.ts` |
| File watching | Import activation `pending.json` only | Same | Same | No settings tree watcher on any OS |
| Line endings | Byte-preserving sync | CRLF unchanged on wire | No normalizer (by design) | Cross-OS gist may preserve CRLF |
| Install transport-chat skill | Linux + macOS install | **Linux-only** guard | **win32 + darwin + linux**; `transport_chat.py` detects `Cursor.exe` via `tasklist` | `install-skill-transport-chat.ts`, `tests/install-skill-transport-chat.test.ts`, `tests/windows-chat-platform.test.ts` |
| `cursor://` auth handler | N/A on Linux dev | Not tested | Unit tests only | Cursor IDE not installed on CI VM |
| Chat compare (diff UI) | **Not implemented** | **Not implemented** | **Not implemented** | Fidelity badges only |
| Marketplace / Open VSX publish | Out of scope | — | — | VSIX packaged only |

## Windows test evidence (this VM)

- **Vitest:** `875 passed` / `875` total on Windows (after pull-journal restore fix for `O_TRUNC` open flags).
- **Prior failures (fixed on this branch):** pull journal replay used `O_WRONLY|O_TRUNC|O_NOFOLLOW`, which Node rejects with `EINVAL` on existing Windows files; restore now uses `O_CREAT|O_WRONLY|O_TRUNC` on win32 after symlink checks.
- **VSIX:** `cursor-sync-0.9.0-staging.14-windows.vsix` under `/opt/cursor/artifacts/`.
- **Sideload:** Auth sub-agent verified warm + cold `vscode://` login and logout on VS Code 1.151.1 with loopback mock API.

## Sub-agent model routing (per Marcelo)

| Agent | Model | Scope |
|-------|-------|--------|
| Linux feature inventory | Composer 2.5 | `docs/_inventory-linux-features.md` |
| Paths / scheduler / tests | Composer 2.5 | paths tests, AST allowlist, vitest env restore |
| Chat / SQLite / Python | Claude Opus 5.6 | transcripts, `windows-chat-platform.test.ts`, sync-engine copy |
| Auth / OTC | Claude Opus 5.6 | `app-auth.ts` cold-start handoff |
| Integration | Opus + coordinator | This branch, matrix, PR |

## Related docs

- Inventory detail: `docs/_inventory-linux-features.md`
- App storage decisions: `docs/app-storage-sync-decisions.md`