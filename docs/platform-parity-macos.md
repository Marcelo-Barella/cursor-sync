# macOS platform parity (Cursor Sync)

Branch: `cursor/macos-platform-parity-b0aa`
Checked on a macOS Apple silicon cloud VM, 2026-12-29. "Before" is `c1dea13`.
Source inventory: `docs/macos-inventory-draft.md`.

Everything marked "Yes" is backed by automated tests or by reading the code. No Cursor app was available on the VM, so nothing here was checked in a running IDE.

## Matrix

| Feature | Linux | macOS (before) | macOS (after) | Notes/evidence |
|---------|-------|----------------|---------------|----------------|
| User data paths | `~/.config/Cursor/User`, `~/.cursor` | Yes: `~/Library/Application Support/Cursor/User`, `~/.cursor` | Yes, with darwin tests | `src/paths.ts`, `tests/paths.test.ts`, `tests/macos-platform-paths.test.ts` |
| Case-insensitive paths and denylist (APFS) | Not applicable | Case mismatches could bypass the denylist or fail root checks | Fixed | `src/fs-path-compare.ts`, `removeEmptyParentDirs` stops at sync root with `pathsAreEqual`, `tests/macos-platform-paths.test.ts` |
| `/var` and `/private/var` aliases in path safety and pull-journal replay | Not applicable | Same directory could be rejected as outside the root | Fixed | `src/app-config-sync-path-safety.ts`, `src/app-config-journal-validate.ts`, `tests/app-config-journal-validate.test.ts` |
| Settings, keybindings, snippets, extensions sync | Yes | Yes | Yes | OS-neutral code on resolved roots; `tests/paths.test.ts`, `tests/macos-platform-paths.test.ts` |
| Filters (`enabledPaths`, `excludeGlobs`) | Yes | Yes | Yes | `tests/paths.test.ts` |
| Gist and R2 storage keys | Yes | Yes | Yes; backslash and NUL segments now rejected on every OS | `src/app-r2-storage.ts`, `tests/app-r2-storage.test.ts` |
| App-storage push, pull, baseline, rollback | Yes | Yes | Yes | OS-neutral; most fixtures still use `sourceOS: "linux"` |
| Sign-in, OTC code, URI callback | Yes | Some macOS callback URL forms not matched | Fixed in unit tests | `src/app-auth.ts`, `tests/app-auth-darwin.test.ts`; no live `cursor://` test |
| Logout and Keychain | Yes | Yes, no darwin tests | Yes, with darwin tests | `tests/app-logout.test.ts`; pending keychain clear does not block a later `setAppSession`; SecretStorage is mocked |
| E2E encryption gate | Yes | Yes | Yes | OS-neutral; `tests/e2e-crypto.test.ts` |
| Scheduled sync | Yes | Yes | Yes | Timer and checksums; `src/scheduler.ts`, `tests/scheduler.test.ts` |
| Import-activation file watcher | Yes | Workspace match failed when case or realpath differed | Fixed | `src/chat-import-activate-watcher.ts`, `tests/macos-platform-paths.test.ts` |
| Workspace lookup for chats | Yes | Lookup failed when the stored path differed by letter case, Unicode form or symlink | Fixed | `src/chat-workspace-context.ts`, `tests/chat-workspace-context.test.ts`, `tests/chat-sqlite-darwin.test.ts` |
| SQLite reads (`store.db`, `state.vscdb`) | Yes | Apple's SQLite failed with error 14 on WAL databases at rest | Fixed with a read-only `immutable=1` retry when there is no WAL content; missing DB paths do not create a file | `src/transcripts-sqlite.ts`, `tests/chat-sqlite-darwin.test.ts`, `tests/sqlite-readonly-exec.test.ts` |
| SQLite writes with the system Python | Yes | Failed with `/usr/bin/python3` | Fixed | `src/transcripts-sqlite.ts`, `tests/chat-sqlite-darwin.test.ts` |
| Locked `state.vscdb` | Failed at once; a failed merge could overwrite the live database | Same as Linux | Reads wait and writes retry; the live database is no longer overwritten. Fixed on every OS | `src/transcripts-import-sidebar.ts`, `tests/chat-sqlite-darwin.test.ts` |
| Chat import and export | Yes; `store.db` export missed messages still in the WAL | Same gap, plus the SQLite failures above | Fixed in unit tests; the WAL gap is fixed on every OS | `src/chat-store-files.ts`, `tests/chat-sqlite-darwin.test.ts`, `tests/chat-persistence.test.ts` |
| Chat verification (checksum, fidelity, `verifyChatImport`) | Yes | Yes | Yes | `tests/chat-import-verify.test.ts`, `tests/chat-bundle-fidelity.test.ts` |
| Install transport-chat skill | Yes | Blocked by a Linux-only check | Yes; `.py` and `.sh` scripts made executable | `src/install-skill-transport-chat.ts`, `tests/install-skill-transport-chat.test.ts` |
| `transport_chat.py` startup | Failed with `ImportError` | Failed with `ImportError` | Fixed on every OS | `cursor_chat_io_common.py` exports activation paths; `cursor_chat_io.py` re-exports via `__getattr__`; `tests/chat-sqlite-darwin.test.ts`, `tests/transport-chat-cursor-running.test.ts` |
| `transport_chat.py` running-Cursor check | `pgrep` for `cursor` and AppImage | No `Cursor.app` check | Detects `Cursor.app` and `Cursor Nightly.app` | `tests/transport-chat-cursor-running.test.ts`; ignores the `CursorUIViewService` system process |
| VSIX packaging | Yes | Not checked | Package builds | `docs/macos-vsix-verify.md`; that VSIX was built before the later fixes on this branch, so rebuild it before a smoke test |

## Expected but missing

| Feature | Linux | macOS | Notes |
|---------|-------|-------|-------|
| Side-by-side chat comparison UI | Missing | Missing | "Comparison" only means checksum, fidelity and verify output |
| macOS instructions for the `cursor` CLI in the activation docs | Present | Missing | `docs/chat-import-activate.md` and its bundled copy describe Linux only |
| Automatic lookup of the CLI inside `Cursor.app` | Not applicable | Missing | `cursor_composer_bridge.py` uses `CURSOR_CLI`, then `cursor` or `code` on `PATH` |
| Documented Python 3 and `sqlite3` prerequisites for macOS | Missing | Missing | Not covered in `README.md` |
| App-storage integration tests with darwin roots | Not applicable | Missing | Push and pull suites mostly use Linux fixtures |

## Not verified on this VM

- Installing the VSIX and running a manual sync, because `cursor` and `code` are not installed.
- Sign-in through a real `cursor://` link.
- transport-chat import and activation against a running Cursor.
- Importing into a live `state.vscdb` while Cursor holds it open.

## Test setup

`vitest.config.ts` sets `maxWorkers: 1` on darwin, so test files run one at a time. Other platforms keep the default. The SQL fuzz corpus test in `tests/sqlite-script-safety.test.ts` has a 120-second timeout.
