import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

vi.mock("vscode", () => import("./__mocks__/vscode.js"));

import { activationWorkspaceMatches } from "../src/chat-import-activate-watcher.js";
import {
  folderPathFromWorkspaceUri,
  folderToProjectKey,
  resolveWorkspaceContext,
} from "../src/chat-workspace-context.js";
import {
  isSameFsPath,
  pythonLauncherArgs,
  scrubbedSubprocessEnv,
  spawnPython3Capture,
  subprocessCommandBasename,
  transportChatSubprocessEnv,
} from "../src/os-runtime.js";
import { copyStateDbTriple } from "../src/sync-engine-ops.js";
import { applyRestoreOperations } from "../src/transcripts-import-plan.js";
import { computeArtifactChecksum } from "../src/transcript-bundle.js";
import { cursorUserDirUnderHome, useTempHomeEnv } from "./temp-home-env.js";

const SCRIPTS_DIR = path.resolve("resources", "transport-chat", "scripts");

const HOLD_DB_SCRIPT = [
  "import sqlite3, sys",
  "c = sqlite3.connect(sys.argv[1], isolation_level=None)",
  "c.execute('PRAGMA journal_mode=WAL')",
  "c.execute('CREATE TABLE IF NOT EXISTS ItemTable (key TEXT, value BLOB)')",
  "c.execute(\"INSERT INTO ItemTable VALUES ('k', 'committed')\")",
  "c.execute('BEGIN IMMEDIATE')",
  "print('ready', flush=True)",
  "sys.stdin.read()",
].join("\n");

async function holdDatabaseOpen(dbPath: string): Promise<ChildProcess> {
  const child = spawn("python", ["-c", HOLD_DB_SCRIPT, dbPath], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  await new Promise<void>((resolve, reject) => {
    child.stdout!.once("data", () => resolve());
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`holder exited ${code}`)));
  });
  return child;
}

async function releaseDatabase(child: ChildProcess): Promise<void> {
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.stdin!.end();
  await exited;
}

describe("python launcher arguments", () => {
  it("pins only the py launcher to Python 3", () => {
    expect(pythonLauncherArgs("py")).toEqual(["-3"]);
    expect(pythonLauncherArgs("C:\\Windows\\PY.EXE")).toEqual(["-3"]);
    expect(pythonLauncherArgs("python3")).toEqual([]);
    expect(pythonLauncherArgs("python")).toEqual([]);
  });

  it("strips .exe regardless of case", () => {
    expect(subprocessCommandBasename("C:\\Python312\\python3.EXE")).toBe("python3");
  });
});

describe.runIf(process.platform === "win32")("Windows chat platform behavior", () => {
  let root: string;
  let restoreEnv: () => void;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "cursor-sync-win-"));
    restoreEnv = useTempHomeEnv(root);
  });

  afterEach(async () => {
    restoreEnv();
    await fs.rm(root, { recursive: true, force: true });
  });

  it("round-trips non-ASCII text through Python stdio", async () => {
    expect(scrubbedSubprocessEnv().PYTHONUTF8).toBe("1");
    const { exitCode, stdout } = await spawnPython3Capture({
      args: ["-c", "import sys; print(sys.argv[1])", "conversa-ção-日本"],
    });
    expect(exitCode).toBe(0);
    expect(stdout.trim()).toBe("conversa-ção-日本");
  });

  it("runs Python through the py launcher", async () => {
    const { exitCode, stdout } = await spawnPython3Capture({
      command: "py",
      args: ["-c", "import sys; print(sys.version_info[0])"],
    });
    expect(exitCode).toBe(0);
    expect(stdout.trim()).toBe("3");
  });

  it("compares folders without regard to case", () => {
    expect(isSameFsPath("c:\\Repo\\App", "C:/repo/app")).toBe(true);
    expect(isSameFsPath("c:\\repo\\app", "c:\\repo\\other")).toBe(false);
    expect(
      activationWorkspaceMatches("C:\\Repo", [{ uri: { fsPath: "c:\\Repo" } }] as never)
    ).toBe(true);
  });

  it("parses VS Code file URIs", () => {
    expect(folderPathFromWorkspaceUri("file:///c%3A/dev/my%20repo")).toBe("c:\\dev\\my repo");
    expect(folderPathFromWorkspaceUri("file://server/share/repo")).toBe("\\\\server\\share\\repo");
    expect(folderPathFromWorkspaceUri("file:///home/user/proj")).toBe("/home/user/proj");
  });

  it("builds a project key that is a legal directory name", async () => {
    expect(folderToProjectKey("C:\\Users\\me\\repo")).toBe("C-Users-me-repo");
    expect(folderToProjectKey("C:\\")).toBe("C-");
    const { exitCode, stdout } = await spawnPython3Capture({
      args: [
        "-c",
        [
          "import sys",
          "sys.path.insert(0, sys.argv[1])",
          "from transport_chat import folder_to_project_key",
          "print(folder_to_project_key(sys.argv[2]))",
        ].join("\n"),
        SCRIPTS_DIR,
        "C:\\",
      ],
      env: transportChatSubprocessEnv(),
    });
    expect(exitCode).toBe(0);
    expect(stdout.trim()).toBe("C-");
  });

  it("resolves the same workspace context in TypeScript and Python", async () => {
    const folder = path.join(root, "Repo ção");
    const lowerDrive = folder[0]!.toLowerCase() + folder.slice(1);
    const wsDir = path.join(cursorUserDirUnderHome(root), "workspaceStorage", "ws-1");
    await fs.mkdir(folder, { recursive: true });
    await fs.mkdir(wsDir, { recursive: true });
    const uri = `file:///${lowerDrive[0]}%3A${encodeURI(lowerDrive.slice(2).replace(/\\/g, "/"))}`;
    await fs.writeFile(path.join(wsDir, "workspace.json"), JSON.stringify({ folder: uri }), "utf8");

    const ts = await resolveWorkspaceContext({ workspaceFolder: lowerDrive });
    const { exitCode, stdout, stderr } = await spawnPython3Capture({
      args: [
        "-c",
        [
          "import json, sys",
          "sys.path.insert(0, sys.argv[1])",
          "from cursor_chat_io_common import resolve_workspace_context",
          "c = resolve_workspace_context(None, sys.argv[2])",
          "print(json.dumps([c.workspace_storage_id, c.folder_fs_path, c.chats_workspace_key, c.workspace_identifier]))",
        ].join("\n"),
        SCRIPTS_DIR,
        lowerDrive,
      ],
      env: transportChatSubprocessEnv(),
    });
    expect(stderr).toBe("");
    expect(exitCode).toBe(0);
    expect(ts!.workspaceStorageId).toBe("ws-1");
    expect(ts!.workspaceIdentifier.uri._sep).toBe(1);
    expect(ts!.workspaceIdentifier.uri.external).toBe(uri);
    expect(JSON.parse(stdout)).toEqual([
      ts!.workspaceStorageId,
      ts!.folderFsPath,
      ts!.chatsWorkspaceKey,
      ts!.workspaceIdentifier,
    ]);
  });

  it("transport_chat cursor_running matches tasklist output", async () => {
    const scriptDirEsc = SCRIPTS_DIR.replace(/\\/g, "\\\\");
    const { exitCode, stdout, stderr } = await spawnPython3Capture({
      args: [
        "-c",
        [
          "import sys, unittest.mock as mock",
          `sys.path.insert(0, r"${scriptDirEsc}")`,
          "import transport_chat",
          "fake_hit = mock.Mock(returncode=0, stdout=b'Cursor.exe    123 Console')",
          "fake_miss = mock.Mock(returncode=0, stdout=b'notepad.exe    1 Console')",
          "with mock.patch('subprocess.run', return_value=fake_hit):",
          "  assert transport_chat.cursor_running()",
          "with mock.patch('subprocess.run', return_value=fake_miss):",
          "  assert not transport_chat.cursor_running()",
          "print('ok')",
        ].join("\n"),
      ],
      env: transportChatSubprocessEnv(),
    });
    expect(stderr).toBe("");
    expect(exitCode).toBe(0);
    expect(stdout.trim()).toBe("ok");
  });

  it("copies a live database another process is writing", async () => {
    const live = path.join(root, "state.vscdb");
    const holder = await holdDatabaseOpen(live);
    try {
      const copy = await copyStateDbTriple(live, path.join(root, "shadow"));
      const read = spawnSync(
        "python",
        [
          "-c",
          "import sqlite3, sys; print(sqlite3.connect(sys.argv[1]).execute('SELECT value FROM ItemTable').fetchone()[0])",
          copy.main,
        ],
        { encoding: "utf8" }
      );
      expect(read.stdout.trim()).toBe("committed");
    } finally {
      await releaseDatabase(holder);
    }
  });

  it("keeps a locked destination intact and explains the lock", async () => {
    const target = path.join(root, "store.db");
    const holder = await holdDatabaseOpen(target);
    try {
      const before = await fs.readFile(target);
      const content = Buffer.from("replacement");
      const result = await applyRestoreOperations(
        { globalStorageUri: { fsPath: path.join(root, "global") } } as never,
        [
          {
            syncKey: "transcripts/p/store.db",
            absolutePath: target,
            content,
            checksum: computeArtifactChecksum(content),
          } as never,
        ],
        { appendLine: () => {} } as never
      );
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining("locked") });
      expect(await fs.readFile(target)).toEqual(before);
      await expect(fs.access(`${target}.tmp`)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await releaseDatabase(holder);
    }
  });
});
