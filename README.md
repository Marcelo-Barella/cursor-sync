# Cursor Sync

Sync user-level Cursor settings and `~/.cursor` assets to a private GitHub Gist or to **Cursor Sync** cloud storage when signed in, with manual push/pull, optional scheduled sync, export/import via private Gists, and configurable extension sync.

[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-support-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/mbarella)

## Install (VSIX sideload)

The **0.9.0** line is installed by sideloading a VSIX. It is **not** published to the Visual Studio Marketplace or Open VSX.

1. Obtain a build artifact (for example `cursor-sync-0.9.0-staging.11.vsix` from CI or `npm run package` in this repository).
2. In Cursor or VS Code, open the Extensions view, choose **Install from VSIX...**, and select the file.
3. Reload the window when prompted.

## Cursor Sync account (0.9.0)

When logged in, settings and selected `~/.cursor` assets sync through the Cursor Sync API and **Cloudflare R2** using short-lived credentials minted by the API (`POST /v1/storage/credentials`).

| Feature | Description |
|---------|-------------|
| **Sign in** | **Cursor Sync: Log in to Cursor Sync** opens `cursor-sync.com` (or the staging site). Complete sign-in in the browser, then paste the one-time login code in the extension (**Enter Login Code**). |
| **Sign out** | **Cursor Sync: Log out** clears the app session and the stored encrypted-sync key from SecretStorage, so encrypted sync must be unlocked again after the next login. |
| **E2E encryption** | Argon2id key derivation and AES-256-GCM envelopes for app storage and encrypted Gist exports when unlocked. Unlock, lock, change passphrase, and rotate recovery key from the sidebar or Command Palette. |
| **Gist sync** | GitHub PAT-based private Gist sync still works alongside or without an app session (scheduler skips Gist quietly when no token is configured). |
| **Sidebar theme** | `cursorSync.appearance.theme`: **system** (default), **dark**, or **light** for the Cursor Sync sidebar webview. |

## What Is Synced

### Cursor User Config

| Platform | Path |
|----------|------|
| Windows  | `%APPDATA%\Cursor\User\` |
| macOS    | `~/Library/Application Support/Cursor/User/` |
| Linux    | `~/.config/Cursor/User/` |

Files included from this root (configurable via `cursorSync.enabledPaths`):
- `settings.json`
- `keybindings.json`
- `snippets/**`
- `extensions.json` (auto-generated list of installed extensions on push)

### Cursor User Data (`~/.cursor`)

Files included from this root:
- `skills/**`
- `skills-cursor/**/SKILL.md`
- `commands/**/*.md`
- `rules/*.mdc`

### Always Excluded

The following are always excluded from sync:
- `.cursor/extensions/`, `.cursor/logs/`, `.cursor/CachedData/`, `.cursor/CachedExtensions/`
- `.cursor/CachedProfilesData/`, `.cursor/Crashpad/`, `.cursor/DawnCache/`, `.cursor/GPUCache/`
- `.cursor/blob_storage/`, `.cursor/Local Storage/`, `.cursor/Session Storage/`
- `.cursor/Network/`, `.cursor/shared_proto_db/`, `.cursor/databases/`
- `.cursor/TransportSecurity`, `.cursor/Cookies*`, `.cursor/*.db`, `.cursor/*.log`
- Generated files anywhere in a synced root: `__pycache__/`, `*.pyc`, `*.pyo`, `.DS_Store` (also ignored when an older push left them in the remote manifest)
- Any file exceeding the configurable size limit (default 512 KB)

## Setup

### 1. Create a GitHub Personal Access Token

1. Go to [GitHub Settings > Developer settings > Personal access tokens > Fine-grained tokens](https://github.com/settings/personal-access-tokens/new).
2. Create a fine-grained token and grant **Account permissions > Gists: Read and write**.
3. Copy the token.

### 2. Configure the Extension

1. Open the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`).
2. Run **Cursor Sync: Configure GitHub**.
3. Paste your token when prompted.
4. The token is validated and stored in VS Code SecretStorage.

### 3. Push Your Settings

1. Run **Cursor Sync: Push Now** from the Command Palette or from the Cursor Sync sidebar (Actions → Push Now).
2. A private Gist is created (or updated) with all synced files.

### 4. Pull on Another Machine

1. Install the extension on the target machine.
2. Configure your GitHub token (step 2).
3. Push first from the source machine, then run **Cursor Sync: Pull Now** on the target.
4. If safe mode is enabled (default), you will be shown a list of files that will change and must confirm.

## Commands

| Command | Description |
|---------|-------------|
| `Cursor Sync: Sync Now` | Automatically determine and execute the right sync action (push, pull, or both) |
| `Cursor Sync: Configure GitHub` | Set or update your GitHub Personal Access Token |
| `Cursor Sync: Push Now` | Upload local settings to the private Gist |
| `Cursor Sync: Pull Now` | Download settings from the Gist and apply locally |
| `Cursor Sync: Show Status` | Display last sync time, direction, file count, and Gist URL |
| `Cursor Sync: Resolve Conflicts` | Resolve files that changed both locally and remotely (shown when conflicts exist) |
| `Cursor Sync: Reset Extension State` | Clear token, sync state, and reset extension settings to defaults |
| `Cursor Sync: Export Settings to Private Gist` | Export selected files to a new **private** Gist; requires token; anyone with the URL can open the gist |
| `Cursor Sync: Import Settings from Private Gist` | Import settings from a Gist by URL or ID using the GitHub API (configure a token for private gists) |
| `Cursor Sync: Install Skill - Transport Chat` | Copy bundled transport-chat scripts to `~/.cursor/skills/transport-chat` on Linux or macOS for `/transport-chat` and CLI agent workflows |

> Transport-chat Python scripts ship inside the extension (`resources/transport-chat/scripts/`). Sidebar chat import/export uses those bundles directly. Run **Install Skill - Transport Chat** only when agents or shell scripts expect the skill under `~/.cursor/skills/transport-chat`.

## Sidebar

The **Cursor Sync** view in the activity bar is a tabbed webview:

### Sync tab
- **Status card** — Shows whether settings are synced, last sync time as a relative timestamp (e.g. "5m ago"), sync direction (push/pull), and the number of tracked files.
- **Sync Now** — A primary button that automatically determines the right action (push, pull, or both).
- **Actions** — Quick-access grid with Push, Pull, Export, and Import.
- **History** — Past sync operations (up to 50 entries) with direction, trigger, file count, status, and relative timestamps.
- **Configure GitHub** — Token setup link.

### Chats tab
- **Recent in this workspace** — Local conversations from `~/.cursor/chats/<md5(workspace)>/<uuid>/store.db`, with one-click Export Bundle / Export to Gist / Reveal Transcripts per row.
- **Imports & bundles** — `cursorSync.chatImports` history (max 200 entries) plus ad-hoc bundle files discovered under `/tmp/chat-transport-*.json` and `<globalStorage>/chat-bundles/*.json`. Each import row offers **Re-activate** (re-runs Phase B without re-writing disk) and **Reveal Transcripts**.
- **Active operation** — Live Phase A / Phase B status while an import runs, driven by the `onChatImportProgress` event emitter.

### Settings tab
Surfaces the most-used `cursorSync.chatImport.*` knobs (activate by default, strict activation, bridge wait result seconds, Python interpreter, auto-reload after import) as editable controls that call `vscode.workspace.getConfiguration().update(...)`.

Commands such as Resolve Conflicts and Reset are available from the Command Palette when applicable. The standalone "Imported Transcripts" tree view (`cursorSync.transcriptBrowser`) was removed in v0.7.0; the three commands remain as one-release deprecation stubs.

## Settings

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `cursorSync.enabledPaths` | `string[]` | *(see path matrix above)* | Glob patterns for included sync paths |
| `cursorSync.excludeGlobs` | `string[]` | `[]` | Additional glob patterns to exclude |
| `cursorSync.schedule.enabled` | `boolean` | `true` | Enable periodic auto-sync (pull and push) |
| `cursorSync.schedule.intervalMin` | `number` | `30` | Minutes between scheduled syncs (minimum 5) |
| `cursorSync.maxFileSizeKB` | `number` | `512` | Skip files larger than this size in KB |
| `cursorSync.syncProfileName` | `string` | `"default"` | Profile name written to the sync manifest |
| `cursorSync.safeMode` | `boolean` | `true` | Require confirmation before pull overwrites local files |
| `cursorSync.syncExtensions.autoInstall` | `boolean` | `true` | On pull, auto-install extensions that are in the synced list but not installed locally |
| `cursorSync.syncExtensions.autoUninstall` | `boolean` | `false` | On pull, auto-uninstall extensions that are installed locally but not in the synced list (use with caution) |

## Export and Import

- **Export**: Run **Cursor Sync: Export Settings to Private Gist**. You choose which synced files to include; a new **private** Gist is created and the URL can be copied to share (e.g. with others or for backup). Requires a configured GitHub token. Anyone with the link can open the gist.
- **Import**: Run **Cursor Sync: Import Settings from Private Gist** and enter a Gist URL or ID. You choose which files to apply locally. The extension uses your configured token to fetch the gist via the GitHub API (required for private gists).

## Chat Export and Import

Single-conversation chat bundles (`type: chat-persistence`, `schemaVersion: 1`) capture transcript JSONL files, an optional `store.db` snapshot, and sidebar metadata for restore into the current workspace.

### Local bundle

- **Save**: Run **Cursor Sync: Save Chat Locally**. Enter a conversation ID (folder name under `agent-transcripts` or `~/.cursor/chats`). The extension builds a `ChatBundle` JSON file under extension global storage (`chat-bundles/`).
- **Load**: Run **Cursor Sync: Load Chat from Local Bundle** and pick a saved bundle file. Transcripts, store, and sidebar state are restored; project mapping is prompted when transcript paths span multiple source projects.

### Private Gist

- **Export**: Run **Cursor Sync: Export Chat to Private Gist** (`cursorSync.exportChatToGist`). Enter a conversation ID; requires a configured GitHub token. Creates a **private** Gist with `chat-bundle.json` only (description: `Cursor Sync - Chat Export`). Copy the URL to share; anyone with the link can open the gist.
- **Import**: Run **Cursor Sync: Import Chat from Private Gist** (`cursorSync.importChatFromGist`). Enter a Gist URL or ID; uses your token for private gists. Fetches and validates `chat-bundle.json`, then restores the conversation. Gists that contain only a transcript manifest are rejected—use **Import Agent Transcripts from Private Gist** for those. Restores without requiring a window reload; imported chats should appear in the sidebar after import (reload only if Cursor UI is stale).

## Agent Transcript Export and Import

- **Export**: Run **Cursor Sync: Export Agent Transcripts to Private Gist**. The extension exports selected `~/.cursor/projects/*/agent-transcripts/**/*.jsonl` files and writes a `transcript-manifest.json` (`schemaVersion: 2`) with transcript/store/sidebar artifact metadata and checksums.
- **Import**: Run **Cursor Sync: Import Agent Transcripts from Private Gist**. Each source project is mapped to a local Cursor project, then selected conversation artifacts are restored with preflight validation before any writes.
- **Deterministic restore mapping**: Store artifacts restore to `~/.cursor/chats/<workspace-key>/<conversation-id>/store.db` using explicit `sourceWorkspaceKey` metadata and import-time workspace mapping when needed, not project-folder heuristics.
- **Sidebar/state behavior**: Sidebar metadata JSON sidecars are restored under `agent-transcripts/<conversation-id>/cursor-sidebar-metadata.json`, and import attempts to merge `composer.composerHeaders` plus optional `composer.composerData` into local `state.vscdb` when payload and DB are available.
- **Reload after state merge**: When state DB merge succeeds, the extension offers a `Reload Window` action because Cursor may not hot-reload SQLite-backed sidebar state.
- **Fallback usability**: Use the Chats tab in the Cursor Sync sidebar (Imports & bundles → Reveal Transcripts) to open restored JSONL files even when native composer rows are not immediately visible.
- **Fidelity guarantee**: Selected transcript JSONL files are preserved as exact UTF-8 bytes across export and import with checksum verification. Import remains backward compatible for `schemaVersion: 1` transcript-only manifests.
- **Degraded restore visibility**: Completion output reports restored counts for transcript/store/sidebar/state merge and warns when sidebar state merge is partial or skipped.
- **Verification**: Use [`docs/transcript-simulation-verification.md`](docs/transcript-simulation-verification.md) for checksum checks, path checks, and full-restore verification.

## Chat bundle import (import-v2)

Works with the **transport-chat** skill (`~/.cursor/skills/transport-chat`):

- **Disk** (transcripts, `store.db`, `state.vscdb`) — Python `cursor_chat_io.py` via `src/chat-transport-scripts.ts`; the extension does not merge `state.vscdb` when the skill is installed. The extension passes its Cursor `User` directory to the scripts as `CURSOR_USER_DIR`, so profiles started with `--user-data-dir` import into that profile's global `state.vscdb`. When running the scripts by hand against such a profile, set `CURSOR_USER_DIR=<user-data-dir>/User`. Before each import the output channel logs the extension version, the script path, `CURSOR_USER_DIR`, and whether the global and workspace `state.vscdb` exist. If either is missing, import stops before writing anything and names the missing file. When a script fails, the **Cursor Sync** output channel shows its exit code and stderr (or its failure lines when stderr is empty), with your home directory shortened to `~`, tokens and passwords masked, and output capped at 60 lines.
- **`sqlite3` CLI**: chat database reads use the first executable `sqlite3` on `PATH` (entries starting with `~` are expanded) with `-safe` when the CLI supports it. The output channel logs whether the CLI supports `-safe`, does not support it, failed to run, or was not found.
- **Without the `sqlite3` CLI**: chat database reads fall back to Python's `sqlite3` module and return the same values as the CLI, including `BLOB`-typed `composer.composerHeaders` and `composer.composerData` rows. If either value cannot be parsed, import leaves it unchanged and reports a warning instead of replacing it, so other chats in the sidebar are not lost.
- **`PATH` seen by the extension**: the extension host takes `PATH` from your login shell, not from a terminal you open later. On macOS and Linux, Cursor started from the Dock or a desktop launcher reads the environment of your login shell (`$SHELL`); Cursor started from a terminal inherits that terminal's environment. On Windows it uses the user and system `PATH`. If you install `sqlite3` or Python, or change `PATH` in your shell profile (for example `~/.profile`, `~/.bash_profile` or `~/.zprofile`), quit and restart Cursor so the extension sees it. Use `cursorSync.chatImport.pythonPath` to pick a specific Python. There is no setting for the `sqlite3` location; put its directory on the login-shell `PATH`, or rely on the Python fallback.
- **IDE** (`composer.createNew`, `composer.createComposer`, `pending.json`, `result.json`) — this extension only. `conversationState` is never passed to `composer.createNew`, because Cursor expects a decoded protobuf there; the imported value stays on disk and is restored after activation.

- **Commands**: **Import Chat Bundle**, **Import Chat Bundle (Activate)**, **Export Chat Bundle**, **Verify Chat Import** (Command Palette).
- **Settings**: `cursorSync.chatImport.*` — mirror transport-chat `import` flags for activation timing.
- **CLI agents**: use `/transport-chat` or `transport_chat.py run`; Phase B completes via the extension watcher. Details: [`docs/chat-import-activate.md`](docs/chat-import-activate.md).

## Extension List Sync

On push, the extension generates an `extensions.json` file listing all installed non-builtin extensions with their IDs and versions. On pull (Gist pull, and Cursor Sync storage manual Pull and Sync Now; scheduled pulls do not change extensions):

- If **Auto-install** is enabled (default): extensions present in the synced list but not installed locally are installed automatically.
- If **Auto-install** is disabled: a notification lists missing extensions with an **Install** action; nothing is installed unless you pick it.
- Extensions installed locally but not in the synced list: if **Auto-uninstall** is enabled, they are uninstalled; if disabled, you are prompted to confirm removal.

Extensions are installed at the latest available version; the synced list records versions for reference only.

## API and sign-in hosts

Developer settings under **Cursor Sync: Developer** (`cursorSync.developer.environment`):

| Preset | API | Website |
|--------|-----|---------|
| **staging** (default on the staging extension branch) | `https://api-staging.cursor-sync.com` | `https://staging.cursor-sync.com` |
| **production** | `https://api.cursor-sync.com` | `https://cursor-sync.com` |
| **local** | `http://localhost:8100` | `http://localhost:3000` |
| **custom** | `cursorSync.developer.apiUrl` | `cursorSync.developer.websiteUrl` |

Invalid or missing custom API/website URLs fail closed with a clear error (no silent fallback to another host). App login opens only trusted website origins (presets above plus your custom website URL when environment is **custom**).

## Security

- Your GitHub PAT and Cursor Sync app session token are stored in VS Code SecretStorage. They never appear in settings files, logs, or telemetry.
- Sync uses a single **private** Gist per token (identified by description "Cursor Sync - Settings Backup"). Export creates an additional **private** Gist when you explicitly run Export; anyone with that URL can open it.
- With an app session, config bytes are stored in your account’s R2 bucket using API-minted temporary credentials; payloads are encrypted client-side when E2E is enabled.
- **Anonymous usage metrics**: When VS Code/Cursor telemetry is enabled, the extension may send anonymous usage events to `POST {apiBase}/v1/telemetry` on the configured Cursor Sync API (no API secret in the extension). Disable via the editor’s telemetry setting (`telemetry.telemetryLevel` / **Telemetry: Enable Telemetry**). Event payloads exclude tokens, gist IDs, file paths, and error message text.

## Conflict Resolution

If a file has changed both locally and remotely since the last sync, push or pull is blocked. Run **Cursor Sync: Resolve Conflicts** to decide for each conflicted file: keep local, keep remote, or skip (decide later). The command is enabled only when there are pending conflicts.

With Cursor Sync storage and safe mode on, a file you unchecked in the pull picker is kept local. Sync Now and scheduled sync leave it alone while your local copy is unchanged; if you edit it, they report a conflict instead of pushing your local copy over the remote version you declined. Kept-local choices are stored per Cursor Sync account: they survive logging out and back in with the same account and are never applied to another account on the same machine. With sync encryption on, Sync Now decrypts the remote file list before planning so these choices apply; if sync encryption is locked, Sync Now stops and asks you to unlock it instead of pushing. The conflict notification offers **Review Pull** (reopens the pull picker for those files) and **Push Local** (asks for confirmation, then uploads your version over the remote one). An explicit **Push** also uploads it. To review the remote version again, run **Pull** and choose **Review** on the "Kept your local" notification. A pull with nothing new to apply does not reopen the picker.

With a GitHub Gist, a file whose remote copy changed and that you unchecked in the pull picker (or every changed file, if you dismiss the picker) is also kept local. Sync Now and scheduled sync leave it alone while it is unchanged and nothing else needs pushing. If you edit it before the next pull, or another local change needs pushing, Sync Now and scheduled sync report a conflict instead of pushing it over the remote version you declined, and **Resolve Conflicts** lists it. Taking the remote file on a later pull, pushing, or a newer remote version clears this state.

Scheduled sync shows a conflict notification once per set of conflicting files, not on every interval. It shows again after a sync without conflicts.

## Recovery

If a pull (or import) fails partway through writing files, all partially written files are automatically rolled back to their pre-pull state using backup snapshots. The extension keeps the last 3 backup snapshots and prunes older ones. Restore from backup is not exposed in the UI; only automatic rollback on failure is performed.

## Reset

**Cursor Sync: Reset Extension State** clears your GitHub token, sync state (e.g. Gist ID, checksums), and resets the following settings to their defaults: `enabledPaths`, `excludeGlobs`, `schedule.enabled`, `schedule.intervalMin`, `maxFileSizeKB`, `syncProfileName`, `safeMode`. It does not change `syncExtensions.autoInstall` or `syncExtensions.autoUninstall`. Use this to start over or move to a new machine without reusing the previous Gist.
