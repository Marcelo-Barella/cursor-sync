import { spawnSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";

const spawnCaptureMock = vi.fn();

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({
      inspect: () => ({}),
    }),
  },
}));

vi.mock("../src/os-runtime.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/os-runtime.js")>();
  return {
    ...actual,
    spawnPython3Capture: (...args: unknown[]) => spawnCaptureMock(...args),
  };
});

const repoRoot = process.cwd();
const scriptsDir = path.join(repoRoot, "resources", "transport-chat", "scripts");
const cliScript = path.join(scriptsDir, "cursor_chat_io.py");
const fixtureBundle = path.join(
  repoRoot,
  "tests",
  "fixtures",
  "chat-partial-state",
  "full-bundle.json"
);
const FIXTURE_CONVERSATION_ID = "43aae2fb-71fc-4e9c-9add-3e995caaaa80";

function baseEnv(home: string): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, HOME: home, USERPROFILE: home };
}

function initStateDb(dbPath: string): void {
  const py = [
    "import sqlite3, sys",
    "c = sqlite3.connect(sys.argv[1])",
    "c.execute('PRAGMA journal_mode=WAL')",
    "c.execute('CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)')",
    "c.execute('CREATE TABLE IF NOT EXISTS cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)')",
    "c.commit()",
  ].join("\n");
  const res = spawnSync("python3", ["-c", py, dbPath], { encoding: "utf-8" });
  expect(res.status).toBe(0);
}

async function makeUserDataDirLayout(): Promise<{
  root: string;
  home: string;
  userDir: string;
  workspaceFolder: string;
  workspaceDb: string;
}> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cs-udd-"));
  const home = path.join(root, "home");
  const userDir = path.join(root, "ud", "User");
  const wsStorage = path.join(userDir, "workspaceStorage", "wsid1");
  const workspaceFolder = path.join(root, "wsB");
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(path.join(userDir, "globalStorage"), { recursive: true });
  await fs.mkdir(wsStorage, { recursive: true });
  await fs.mkdir(workspaceFolder, { recursive: true });
  initStateDb(path.join(userDir, "globalStorage", "state.vscdb"));
  const workspaceDb = path.join(wsStorage, "state.vscdb");
  initStateDb(workspaceDb);
  await fs.writeFile(
    path.join(wsStorage, "workspace.json"),
    JSON.stringify({ folder: `file://${workspaceFolder}` }),
    "utf8"
  );
  return { root, home, userDir, workspaceFolder, workspaceDb };
}

function findValues(node: unknown, key: string, out: unknown[] = []): unknown[] {
  if (Array.isArray(node)) {
    for (const item of node) {
      findValues(item, key, out);
    }
  } else if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (k === key) {
        out.push(v);
      }
      findValues(v, key, out);
    }
  }
  return out;
}

describe("chat import with a separate --user-data-dir", () => {
  afterEach(async () => {
    spawnCaptureMock.mockReset();
    const { setActiveExtensionContext } = await import("../src/extension-host-context.js");
    setActiveExtensionContext(undefined as unknown as vscode.ExtensionContext);
  });

  it("runPythonDiskImport passes CURSOR_USER_DIR from the extension globalStorageUri", async () => {
    const userDir = path.join(os.tmpdir(), "cs-udd-spawn", "ud", "User");
    const { setActiveExtensionContext } = await import("../src/extension-host-context.js");
    setActiveExtensionContext({
      globalStorageUri: {
        fsPath: path.join(userDir, "globalStorage", "marcelobarella.cursor-sync"),
      },
    } as unknown as vscode.ExtensionContext);
    spawnCaptureMock.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });

    const { runPythonDiskImport } = await import("../src/chat-transport-scripts.js");
    await runPythonDiskImport({
      bundlePath: "/tmp/fake-bundle.json",
      workspaceFolder: os.tmpdir(),
      extensionPath: repoRoot,
    });

    const call = spawnCaptureMock.mock.calls[0]?.[0] as { env?: NodeJS.ProcessEnv };
    expect(call.env?.CURSOR_USER_DIR).toBe(userDir);
    expect(call.env?.HOME).toBe(process.env.HOME);
  });

  it("python cursor_config_root honors CURSOR_USER_DIR over HOME", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "cs-udd-home-"));
    const userDir = path.join(home, "elsewhere", "User");
    const py = [
      "import sys",
      `sys.path.insert(0, ${JSON.stringify(scriptsDir)})`,
      "from cursor_chat_io_common import cursor_config_root, global_state_db_path",
      "print(cursor_config_root())",
      "print(global_state_db_path())",
    ].join(";");
    const res = spawnSync("python3", ["-c", py], {
      env: { ...baseEnv(home), CURSOR_USER_DIR: userDir },
      encoding: "utf-8",
    });
    expect(res.status).toBe(0);
    const [root, globalDb] = res.stdout.trim().split(/\r?\n/);
    expect(root).toBe(userDir);
    expect(globalDb).toBe(path.join(userDir, "globalStorage", "state.vscdb"));
  });

  it("disk import passes verify and round-trips title and capabilities", async () => {
    const layout = await makeUserDataDirLayout();
    const env = { ...baseEnv(layout.home), CURSOR_USER_DIR: layout.userDir };

    const imported = spawnSync(
      "python3",
      [
        cliScript,
        "import",
        fixtureBundle,
        "--workspace-folder",
        layout.workspaceFolder,
        "--state-db",
        layout.workspaceDb,
      ],
      { env, encoding: "utf-8" }
    );
    expect(imported.stderr).not.toMatch(/Global state\.vscdb was not updated/);
    expect(`${imported.stdout}\n${imported.stderr}`).not.toMatch(/\[FAIL\]/);
    expect(imported.status).toBe(0);

    const outPath = path.join(layout.root, "out.json");
    const exported = spawnSync(
      "python3",
      [cliScript, "export", FIXTURE_CONVERSATION_ID, "-o", outPath, "--state-db", layout.workspaceDb],
      { env, encoding: "utf-8" }
    );
    expect(exported.status).toBe(0);

    const original = JSON.parse(await fs.readFile(fixtureBundle, "utf8")) as Record<string, unknown>;
    const roundTrip = JSON.parse(await fs.readFile(outPath, "utf8")) as Record<string, unknown>;
    expect(roundTrip.title).toBe(original.title);
    expect(findValues(roundTrip, "capabilities")).toEqual(findValues(original, "capabilities"));
  }, 60_000);

  it("disk import without CURSOR_USER_DIR reports the actionable global-state path", async () => {
    const layout = await makeUserDataDirLayout();
    const res = spawnSync(
      "python3",
      [
        cliScript,
        "import",
        fixtureBundle,
        "--workspace-folder",
        layout.workspaceFolder,
        "--state-db",
        layout.workspaceDb,
      ],
      { env: baseEnv(layout.home), encoding: "utf-8" }
    );
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/CURSOR_USER_DIR/);
    expect(res.stderr).not.toMatch(/--no-global-state/);
  }, 60_000);
});

describe("summarizePythonFailureOutput", () => {
  it("keeps error, warning and FAIL lines from stderr and stdout", async () => {
    const { summarizePythonFailureOutput } = await import("../src/chat-transport-scripts.js");
    const summary = summarizePythonFailureOutput(
      "Wrote store.db\nwarning: Global state.vscdb not found at /x\n",
      "[OK] store.db\n[FAIL] global.composerHeaders missing\n"
    );
    expect(summary).toBe(
      "warning: Global state.vscdb not found at /x\n[FAIL] global.composerHeaders missing"
    );
  });

  it("falls back to all non-empty lines when no cause line is present", async () => {
    const { summarizePythonFailureOutput } = await import("../src/chat-transport-scripts.js");
    expect(summarizePythonFailureOutput("boom\n", "\n")).toBe("boom");
  });
});
