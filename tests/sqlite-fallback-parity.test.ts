import { spawnSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";

vi.mock("vscode", () => import("./__mocks__/vscode.js"));

import type { ChatBundle } from "../src/chat-persistence.js";
import {
  mergeSidebarIntoStateDb,
  repairComposerDataAfterActivation,
  type WorkspaceIdentifier,
} from "../src/chat-import-merge.js";
import { verifyChecksAllOk, verifyImportVisibility } from "../src/chat-import-verify.js";
import { sidebarSnapshotHasComposerData } from "../src/chat-partial-state.js";
import { composerStateValueText, unreadableComposerStateKeys } from "../src/composer-merge.js";
import { md5FolderKey } from "../src/chat-workspace-context.js";
import { setActiveExtensionContext } from "../src/extension-host-context.js";
import {
  resetSqlite3CliSafeFlagCacheForTests,
  sqlite3CliSupportsSafeFlag,
} from "../src/os-runtime.js";
import {
  SQLITE_PYTHON_FALLBACK_SCRIPT,
  querySqliteRows,
  resetPythonSqliteInterpreterCacheForTests,
} from "../src/transcripts-sqlite.js";

type SqliteMode = "cli" | "python-fallback";
type StorageClass = "text" | "blob";

const SQLITE_MODES: SqliteMode[] = ["cli", "python-fallback"];
const STORAGE_CLASSES: StorageClass[] = ["text", "blob"];
const KEEP_ID = "11111111-2222-3333-4444-555555555555";
const FIXED_NOW_MS = 1774872000100;
const repoRoot = process.cwd();
const fixtureDir = path.join(repoRoot, "tests", "fixtures");
const cliScript = path.join(repoRoot, "resources", "transport-chat", "scripts", "cursor_chat_io.py");
const partialStateBundlePath = path.join(fixtureDir, "chat-partial-state", "full-bundle.json");
const PYTHON_IMPORT_CONVERSATION_ID = "43aae2fb-71fc-4e9c-9add-3e995caaaa80";

const hasSqlite3Cli =
  process.platform !== "win32" && spawnSync("sqlite3", ["-safe", "-version"]).status === 0;
const hasPython3 = spawnSync("python3", ["-c", "import sqlite3"]).status === 0;
const canCompareModes = hasSqlite3Cli && hasPython3;

let noCliBinDir = "";
const tmpRoots: string[] = [];

function resetSqliteCaches(): void {
  resetSqlite3CliSafeFlagCacheForTests();
  resetPythonSqliteInterpreterCacheForTests();
}

async function withSqliteMode<T>(mode: SqliteMode, fn: () => Promise<T>): Promise<T> {
  const savedPath = process.env.PATH;
  if (mode === "python-fallback") {
    process.env.PATH = noCliBinDir;
  }
  resetSqliteCaches();
  try {
    expect(sqlite3CliSupportsSafeFlag()).toBe(mode === "cli");
    return await fn();
  } finally {
    process.env.PATH = savedPath;
    resetSqliteCaches();
  }
}

async function makeTmpRoot(prefix: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tmpRoots.push(root);
  return root;
}

function runPython(script: string, args: string[], env?: NodeJS.ProcessEnv): string {
  const res = spawnSync("python3", ["-c", script, ...args], { encoding: "utf-8", env });
  expect(res.stderr).toBe("");
  expect(res.status).toBe(0);
  return res.stdout;
}

function seedStateDb(
  dbPath: string,
  storage: StorageClass,
  values: Record<string, string>
): void {
  runPython(
    [
      "import json, sqlite3, sys",
      "conn = sqlite3.connect(sys.argv[1])",
      "conn.execute('CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)')",
      "conn.execute('CREATE TABLE IF NOT EXISTS cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)')",
      "for k, v in json.loads(sys.argv[3]).items():",
      "    conn.execute('INSERT INTO ItemTable VALUES (?, ?)', (k, v.encode('utf-8') if sys.argv[2] == 'blob' else v))",
      "conn.commit()",
      "conn.close()",
    ].join("\n"),
    [dbPath, storage, JSON.stringify(values)]
  );
}

function keepStateValues(): Record<string, string> {
  return {
    "composer.composerHeaders": JSON.stringify({
      allComposers: [{ type: "head", composerId: KEEP_ID, name: "keep", lastUpdatedAt: 1 }],
    }),
    "composer.composerData": JSON.stringify({
      [KEEP_ID]: { composerId: KEEP_ID, name: "keep", conversationMap: { a: { text: "kept" } } },
    }),
  };
}

function dumpItemTable(dbPath: string): Record<string, { type: string; text: string | null }> {
  const out = runPython(
    [
      "import json, sqlite3, sys",
      "conn = sqlite3.connect(sys.argv[1])",
      "rows = conn.execute('SELECT key, typeof(value), CAST(value AS TEXT) FROM ItemTable ORDER BY key').fetchall()",
      "print(json.dumps({k: {'type': t, 'text': v} for k, t, v in rows}))",
    ].join("\n"),
    [dbPath]
  );
  return JSON.parse(out) as Record<string, { type: string; text: string | null }>;
}

function normalizeRandomKeys(value: unknown): unknown {
  if (typeof value === "string") {
    return /^[A-Za-z0-9+/]{43}=$/.test(value) ? "<random-32-byte-key>" : value;
  }
  if (Array.isArray(value)) {
    return value.map(normalizeRandomKeys);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, normalizeRandomKeys(v)])
    );
  }
  return value;
}

function parsedComposerState(dbPath: string): {
  headerIds: string[];
  dataIds: string[];
  normalized: unknown;
  types: Record<string, string>;
} {
  const dump = dumpItemTable(dbPath);
  const headers = JSON.parse(dump["composer.composerHeaders"]?.text ?? "{}") as {
    allComposers?: Array<{ composerId?: string }>;
  };
  const data = JSON.parse(dump["composer.composerData"]?.text ?? "{}") as Record<string, unknown>;
  return {
    headerIds: (headers.allComposers ?? []).map((c) => String(c.composerId)),
    dataIds: Object.keys(data),
    normalized: normalizeRandomKeys({ headers, data }),
    types: Object.fromEntries(Object.entries(dump).map(([k, v]) => [k, v.type])),
  };
}

async function loadJson<T>(filePath: string): Promise<T> {
  return JSON.parse(await fs.readFile(filePath, "utf8")) as T;
}

beforeAll(async () => {
  noCliBinDir = await makeTmpRoot("cs-no-sqlite3-bin-");
  if (!hasPython3) {
    return;
  }
  const pythonExe = spawnSync("python3", ["-c", "import sys; print(sys.executable)"], {
    encoding: "utf-8",
  }).stdout.trim();
  await fs.symlink(pythonExe, path.join(noCliBinDir, "python3"));
});

afterEach(() => {
  vi.useRealTimers();
  resetSqliteCaches();
  setActiveExtensionContext(undefined as unknown as vscode.ExtensionContext);
});

afterAll(async () => {
  for (const root of tmpRoots) {
    await fs.rm(root, { recursive: true, force: true });
  }
});

describe("composer state value guards", () => {
  it("decodes hex, stringifies objects and passes text through", () => {
    const json = '{"allComposers":[]}';
    expect(composerStateValueText(Buffer.from(json, "utf-8").toString("hex"))).toBe(json);
    expect(composerStateValueText(json)).toBe(json);
    expect(composerStateValueText({ a: 1 })).toBe('{"a":1}');
    expect(composerStateValueText(null)).toBeUndefined();
    expect(composerStateValueText(undefined)).toBeUndefined();
  });

  it("flags only non-empty values that are not JSON objects", () => {
    expect(
      unreadableComposerStateKeys({
        "composer.composerHeaders": '{"allComposers":[]}',
        "composer.composerData": undefined,
      })
    ).toEqual([]);
    expect(unreadableComposerStateKeys({ "composer.composerHeaders": "  " })).toEqual([]);
    expect(
      unreadableComposerStateKeys({
        "composer.composerHeaders": "{truncated",
        "composer.composerData": "[1]",
      })
    ).toEqual(["composer.composerHeaders", "composer.composerData"]);
    expect(unreadableComposerStateKeys({ "composer.composerData": "null" })).toEqual([
      "composer.composerData",
    ]);
  });
});

describe.skipIf(!canCompareModes)("sqlite3 CLI vs Python fallback: read parity", () => {
  it("fallback script emits the same JSON as sqlite3 -json for TEXT, UTF-8 BLOB, NULL and INTEGER", async () => {
    const root = await makeTmpRoot("cs-parity-read-");
    const dbPath = path.join(root, "state.vscdb");
    runPython(
      [
        "import sqlite3, sys",
        "conn = sqlite3.connect(sys.argv[1])",
        "conn.execute('CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value BLOB)')",
        "rows = [('a.text', '{\"t\":1}'), ('b.blob', '{\"b\":\"caf\\u00e9 \\u65e5\\u672c\"}'.encode('utf-8')), ('c.null', None), ('d.int', 42), ('e.text.unicode', 'line1\\nline2 \\u2713')]",
        "conn.executemany('INSERT INTO ItemTable VALUES (?, ?)', rows)",
        "conn.commit()",
        "conn.close()",
      ].join("\n"),
      [dbPath]
    );
    const sql = "SELECT key, value FROM ItemTable ORDER BY key;";
    const cli = spawnSync("sqlite3", ["-safe", "-readonly", "-json", dbPath, sql], {
      encoding: "utf-8",
    });
    expect(cli.status).toBe(0);
    const fallback = spawnSync("python3", ["-c", SQLITE_PYTHON_FALLBACK_SCRIPT, dbPath, sql], {
      encoding: "utf-8",
    });
    expect(fallback.status).toBe(0);
    const cliRows = JSON.parse(cli.stdout) as unknown[];
    const fallbackRows = JSON.parse(fallback.stdout) as unknown[];
    expect(fallbackRows).toEqual(cliRows);
    expect(fallbackRows).toContainEqual({ key: "b.blob", value: '{"b":"caf\u00e9 \u65e5\u672c"}' });
  });

  it("fallback script returns non-UTF-8 BLOBs as hex instead of failing", async () => {
    const root = await makeTmpRoot("cs-parity-bin-");
    const dbPath = path.join(root, "state.vscdb");
    runPython(
      [
        "import sqlite3, sys",
        "conn = sqlite3.connect(sys.argv[1])",
        "conn.execute('CREATE TABLE t (k TEXT, v BLOB)')",
        "conn.execute('INSERT INTO t VALUES (?, ?)', ('bin', bytes([0xff, 0x00, 0x10])))",
        "conn.commit()",
        "conn.close()",
      ].join("\n"),
      [dbPath]
    );
    const fallback = spawnSync(
      "python3",
      ["-c", SQLITE_PYTHON_FALLBACK_SCRIPT, dbPath, "SELECT k, v FROM t;"],
      { encoding: "utf-8" }
    );
    expect(fallback.status).toBe(0);
    expect(JSON.parse(fallback.stdout)).toEqual([{ k: "bin", v: "ff0010" }]);
  });

  it.each(STORAGE_CLASSES)(
    "runSqliteQuery returns identical composer rows with and without sqlite3 on PATH (%s storage)",
    async (storage) => {
      const root = await makeTmpRoot("cs-parity-query-");
      const dbPath = path.join(root, "state.vscdb");
      seedStateDb(dbPath, storage, keepStateValues());
      const sql =
        "SELECT key, value FROM ItemTable WHERE key IN ('composer.composerHeaders', 'composer.composerData') ORDER BY key;";
      const byMode: Record<string, unknown> = {};
      for (const mode of SQLITE_MODES) {
        byMode[mode] = await withSqliteMode(mode, () => querySqliteRows(dbPath, sql));
      }
      expect(byMode["python-fallback"]).toEqual(byMode.cli);
      const rows = byMode.cli as Array<{ key: string; value: unknown }>;
      expect(Object.fromEntries(rows.map((r) => [r.key, JSON.parse(String(r.value))]))).toEqual(
        Object.fromEntries(
          Object.entries(keepStateValues()).map(([k, v]) => [k, JSON.parse(v)])
        )
      );
    },
    30_000
  );
});

describe.skipIf(!canCompareModes)("sqlite3 CLI vs Python fallback: composer state write parity", () => {
  const workspaceIdentifierPath = path.join(fixtureDir, "chat-import-merge", "workspace-identifier.json");
  const bundlePath = path.join(fixtureDir, "chat-import-merge", "bundle.json");

  async function runTsWritePath(dbPath: string): Promise<{ merged: boolean; warnings: string[] }> {
    const bundle = await loadJson<ChatBundle>(bundlePath);
    const workspaceIdentifier = await loadJson<WorkspaceIdentifier>(workspaceIdentifierPath);
    const result = await mergeSidebarIntoStateDb(dbPath, bundle, workspaceIdentifier);
    await repairComposerDataAfterActivation(dbPath, bundle.conversationId, {
      composerId: bundle.conversationId,
      conversationMap: { b1: { bubbleId: "b1", text: "hydrated" } },
      status: "completed",
    });
    return result;
  }

  it.each(STORAGE_CLASSES)(
    "mergeSidebarIntoStateDb + repairComposerDataAfterActivation write identical composerHeaders/composerData (%s existing rows)",
    async (storage) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(FIXED_NOW_MS);
      const bundle = await loadJson<ChatBundle>(bundlePath);
      const states: Record<string, ReturnType<typeof parsedComposerState>> = {};
      for (const mode of SQLITE_MODES) {
        const root = await makeTmpRoot("cs-parity-write-");
        const dbPath = path.join(root, "state.vscdb");
        seedStateDb(dbPath, storage, keepStateValues());
        const result = await withSqliteMode(mode, () => runTsWritePath(dbPath));
        expect(result).toEqual({ merged: true, warnings: [] });
        states[mode] = parsedComposerState(dbPath);
      }
      const cli = states.cli!;
      const fallback = states["python-fallback"]!;
      expect(fallback.normalized).toEqual(cli.normalized);
      expect(fallback.types).toEqual(cli.types);
      for (const state of [cli, fallback]) {
        expect(state.headerIds).toContain(KEEP_ID);
        expect(state.headerIds).toContain(bundle.conversationId);
        expect(state.dataIds).toContain(KEEP_ID);
        expect(state.dataIds).toContain(bundle.conversationId);
      }
    },
    60_000
  );

  it.each(SQLITE_MODES)(
    "an unreadable existing composerHeaders value is left untouched (%s)",
    async (mode) => {
      const root = await makeTmpRoot("cs-parity-unreadable-");
      const dbPath = path.join(root, "state.vscdb");
      const values = { ...keepStateValues(), "composer.composerHeaders": "{truncated" };
      seedStateDb(dbPath, "blob", values);
      const before = dumpItemTable(dbPath);
      const bundle = await loadJson<ChatBundle>(bundlePath);
      const workspaceIdentifier = await loadJson<WorkspaceIdentifier>(workspaceIdentifierPath);
      const result = await withSqliteMode(mode, () =>
        mergeSidebarIntoStateDb(dbPath, bundle, workspaceIdentifier)
      );
      expect(result.merged).toBe(false);
      expect(result.warnings.join("\n")).toMatch(
        /composer\.composerHeaders in .* could not be parsed; left unchanged/
      );
      expect(dumpItemTable(dbPath)).toEqual(before);
    },
    30_000
  );

  it.each(SQLITE_MODES)(
    "repairComposerDataAfterActivation refuses to replace an unreadable composerData (%s)",
    async (mode) => {
      const root = await makeTmpRoot("cs-parity-unreadable-data-");
      const dbPath = path.join(root, "state.vscdb");
      seedStateDb(dbPath, "text", { ...keepStateValues(), "composer.composerData": "[1,2" });
      const before = dumpItemTable(dbPath);
      await expect(
        withSqliteMode(mode, () =>
          repairComposerDataAfterActivation(dbPath, "cid", {
            conversationMap: { b1: { text: "x" } },
          })
        )
      ).rejects.toThrow(/composer\.composerData in .* could not be parsed/);
      expect(dumpItemTable(dbPath)).toEqual(before);
    },
    30_000
  );
});

describe.skipIf(!canCompareModes)("transport-chat disk import verified under both SQLite paths", () => {
  async function makeLayout(storage: StorageClass, globalValues: Record<string, string>) {
    const root = await makeTmpRoot("cs-parity-import-");
    const home = path.join(root, "home");
    const userDir = path.join(root, "ud", "User");
    const wsStorage = path.join(userDir, "workspaceStorage", "wsid1");
    const workspaceFolder = path.join(root, "wsB");
    await fs.mkdir(home, { recursive: true });
    await fs.mkdir(path.join(userDir, "globalStorage"), { recursive: true });
    await fs.mkdir(wsStorage, { recursive: true });
    await fs.mkdir(workspaceFolder, { recursive: true });
    const globalDb = path.join(userDir, "globalStorage", "state.vscdb");
    const workspaceDb = path.join(wsStorage, "state.vscdb");
    seedStateDb(globalDb, storage, globalValues);
    seedStateDb(workspaceDb, storage, {});
    await fs.writeFile(
      path.join(wsStorage, "workspace.json"),
      JSON.stringify({ folder: `file://${workspaceFolder}` }),
      "utf8"
    );
    setActiveExtensionContext({
      globalStorageUri: { fsPath: path.join(userDir, "globalStorage", "marcelobarella.cursor-sync") },
    } as unknown as vscode.ExtensionContext);
    return { root, home, userDir, workspaceFolder, globalDb, workspaceDb };
  }

  function runDiskImport(layout: Awaited<ReturnType<typeof makeLayout>>) {
    return spawnSync(
      "python3",
      [
        cliScript,
        "import",
        partialStateBundlePath,
        "--workspace-folder",
        layout.workspaceFolder,
        "--state-db",
        layout.workspaceDb,
      ],
      {
        encoding: "utf-8",
        env: {
          PATH: noCliBinDir,
          HOME: layout.home,
          USERPROFILE: layout.home,
          CURSOR_USER_DIR: layout.userDir,
        },
      }
    );
  }

  it.each(STORAGE_CLASSES)(
    "python import keeps existing chats and passes the TS verify with and without sqlite3 (%s existing rows)",
    async (storage) => {
      const layout = await makeLayout(storage, keepStateValues());
      const imported = runDiskImport(layout);
      expect(`${imported.stdout}\n${imported.stderr}`).not.toMatch(/\[FAIL\]/);
      expect(imported.status).toBe(0);

      const globalState = parsedComposerState(layout.globalDb);
      expect(globalState.headerIds).toContain(KEEP_ID);
      expect(globalState.headerIds).toContain(PYTHON_IMPORT_CONVERSATION_ID);
      expect(globalState.dataIds).toContain(KEEP_ID);

      const bundle = await loadJson<ChatBundle>(partialStateBundlePath);
      const workspaceContext = {
        workspaceStorageId: "wsid1",
        folderFsPath: layout.workspaceFolder,
        chatsWorkspaceKey: md5FolderKey(path.resolve(layout.workspaceFolder)),
        workspaceIdentifier: { id: "wsid1", uri: { fsPath: layout.workspaceFolder } },
      };
      const reports: Record<string, unknown> = {};
      for (const mode of SQLITE_MODES) {
        const checks = await withSqliteMode(mode, () =>
          verifyImportVisibility(
            PYTHON_IMPORT_CONVERSATION_ID,
            workspaceContext as Parameters<typeof verifyImportVisibility>[1],
            {
              expectRichComposerData: sidebarSnapshotHasComposerData(
                bundle,
                PYTHON_IMPORT_CONVERSATION_ID
              ),
              expectStore: true,
              deps: { chatsRoot: () => path.join(layout.home, ".cursor", "chats") },
            }
          )
        );
        expect(checks.filter((c) => c.status === "FAIL")).toEqual([]);
        expect(verifyChecksAllOk(checks)).toBe(true);
        reports[mode] = checks;
      }
      expect(reports["python-fallback"]).toEqual(reports.cli);
    },
    90_000
  );

  it.each(STORAGE_CLASSES)(
    "activation input built from disk is identical with and without sqlite3 (%s existing rows)",
    async (storage) => {
      const layout = await makeLayout(storage, keepStateValues());
      const fullBundle = await loadJson<ChatBundle>(partialStateBundlePath);
      const sidebar = { ...(fullBundle.sidebarSnapshot as Record<string, unknown>) };
      delete sidebar.composerData;
      const headerOnlyBundle = { ...fullBundle, sidebarSnapshot: sidebar } as ChatBundle;
      const headerOnlyPath = path.join(layout.root, "header-only-bundle.json");
      await fs.writeFile(headerOnlyPath, JSON.stringify(headerOnlyBundle), "utf8");
      const imported = spawnSync(
        "python3",
        [
          cliScript,
          "import",
          headerOnlyPath,
          "--workspace-folder",
          layout.workspaceFolder,
          "--state-db",
          layout.workspaceDb,
        ],
        {
          encoding: "utf-8",
          env: {
            PATH: noCliBinDir,
            HOME: layout.home,
            USERPROFILE: layout.home,
            CURSOR_USER_DIR: layout.userDir,
          },
        }
      );
      expect(imported.status).toBe(0);
      runPython(
        [
          "import sqlite3, sys",
          "conn = sqlite3.connect(sys.argv[1])",
          "conn.execute('PRAGMA journal_mode=WAL')",
          "conn.execute('INSERT INTO cursorDiskKV VALUES (?, ?)', ('agentKv:blob:0a0b', bytes([0x0a, 0x04, 0xff, 0xfe, 0x00, 0x01])))",
          "conn.commit()",
          "conn.close()",
        ].join("\n"),
        [layout.globalDb]
      );

      const { enrichBundleWithLiveDiskKv } = await import("../src/chat-disk-kv-export.js");
      const { readRichComposerDataEntryFromStateDb } = await import("../src/chat-import-merge.js");
      const {
        buildActivationManifest,
        enrichManifestPartialStateFromDisk,
        normalizeActivationManifest,
      } = await import("../src/chat-import-activate.js");
      const { partialStateForCreateNewCommand, partialStateSafeForCreateNew } = await import(
        "../src/chat-partial-state.js"
      );
      const workspaceContext = {
        workspaceStorageId: "wsid1",
        folderFsPath: layout.workspaceFolder,
        chatsWorkspaceKey: md5FolderKey(path.resolve(layout.workspaceFolder)),
        workspaceIdentifier: { id: "wsid1", uri: { fsPath: layout.workspaceFolder } },
      } as Parameters<typeof buildActivationManifest>[2];

      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(FIXED_NOW_MS);
      const byMode: Record<string, unknown> = {};
      for (const mode of SQLITE_MODES) {
        byMode[mode] = await withSqliteMode(mode, async () => {
          const enriched = await enrichBundleWithLiveDiskKv(fullBundle, { retries: 1 });
          const rich = await readRichComposerDataEntryFromStateDb(
            layout.globalDb,
            PYTHON_IMPORT_CONVERSATION_ID
          );
          const manifest = normalizeActivationManifest(
            buildActivationManifest(
              headerOnlyBundle,
              PYTHON_IMPORT_CONVERSATION_ID,
              workspaceContext
            ) as unknown as Record<string, unknown>
          );
          const hydrated = await enrichManifestPartialStateFromDisk(manifest, "wsid1");
          const partial = manifest.partialState as Record<string, unknown>;
          return normalizeRandomKeys({
            diskKvSnapshot: enriched.bundle.diskKvSnapshot,
            rich,
            hydrated,
            safeForCreateNew: partialStateSafeForCreateNew(partial),
            createNewPartial: partialStateForCreateNewCommand(partial),
          });
        });
      }
      expect(byMode["python-fallback"]).toEqual(byMode.cli);
      const result = byMode.cli as {
        diskKvSnapshot?: { rowCount: number };
        rich: Record<string, unknown> | null;
        hydrated: boolean;
        safeForCreateNew: boolean;
        createNewPartial: Record<string, unknown>;
      };
      expect(result.diskKvSnapshot?.rowCount).toBeGreaterThan(0);
      expect(result.rich?.composerId).toBe(PYTHON_IMPORT_CONVERSATION_ID);
      expect(result.hydrated).toBe(true);
      expect(result.safeForCreateNew).toBe(true);
      expect(result.createNewPartial).not.toHaveProperty("conversationState");
      expect(result.createNewPartial.composerId).toBe(PYTHON_IMPORT_CONVERSATION_ID);
    },
    120_000
  );

  it("python import leaves an unreadable global composerHeaders untouched and says why", async () => {
    const values = { ...keepStateValues(), "composer.composerHeaders": "{truncated" };
    const layout = await makeLayout("blob", values);
    const before = dumpItemTable(layout.globalDb);
    const imported = runDiskImport(layout);
    expect(`${imported.stdout}\n${imported.stderr}`).toMatch(
      /composer\.composerHeaders in .* could not be parsed; left unchanged so other chats are not dropped/
    );
    expect(dumpItemTable(layout.globalDb)).toEqual(before);
  }, 90_000);
});
