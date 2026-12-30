import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

vi.mock("vscode", () => import("./__mocks__/vscode.js"));

const execFileAsync = promisify(execFile);
const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const templatePath = path.join(repoRoot, "resources", "golden-chat-store.template.db");
const APPLE_PATH = "/usr/bin:/bin";
const appleSqliteAvailable = (() => {
  if (process.platform !== "darwin") {
    return false;
  }
  try {
    execFileSync("/usr/bin/python3", ["-c", "import sqlite3"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const HOLD_OPEN_SCRIPT = `
import sqlite3, sys, time
conn = sqlite3.connect(sys.argv[1], isolation_level=None)
conn.execute("PRAGMA wal_autocheckpoint=0")
for statement in sys.argv[3:]:
    conn.execute(statement)
print("ready", flush=True)
time.sleep(float(sys.argv[2]))
`;

describe.runIf(process.platform === "darwin")("chat SQLite access with the system SQLite", () => {
  const originalEnv = { ...process.env };
  const holders: ChildProcess[] = [];
  let tmpRoot: string;
  let dbPath: string;

  async function createWalDb(targetPath: string): Promise<void> {
    await execFileAsync("python3", [
      "-c",
      [
        "import sqlite3, sys",
        "conn = sqlite3.connect(sys.argv[1])",
        "conn.execute('PRAGMA journal_mode=wal')",
        "conn.execute('CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value BLOB)')",
        "conn.execute(\"INSERT INTO ItemTable VALUES ('base', '1')\")",
        "conn.commit()",
        "conn.close()",
      ].join("\n"),
      targetPath,
    ]);
    await fs.rm(`${targetPath}-wal`, { force: true });
    await fs.rm(`${targetPath}-shm`, { force: true });
  }

  async function holdOpen(targetPath: string, seconds: number, statements: string[]): Promise<void> {
    const child = spawn("python3", ["-c", HOLD_OPEN_SCRIPT, targetPath, String(seconds), ...statements]);
    holders.push(child);
    await new Promise<void>((resolve, reject) => {
      child.stdout.once("data", () => resolve());
      child.once("error", reject);
      child.once("exit", (code) => reject(new Error(`holder exited early: ${code}`)));
    });
  }

  beforeEach(async () => {
    vi.resetModules();
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cursor-sync-darwin-sqlite-"));
    const storageDir = path.join(tmpRoot, "Library", "Application Support", "Cursor", "User", "globalStorage");
    await fs.mkdir(storageDir, { recursive: true });
    dbPath = path.join(storageDir, "state.vscdb");
    await createWalDb(dbPath);
  });

  afterEach(async () => {
    for (const child of holders.splice(0)) {
      child.kill("SIGKILL");
    }
    process.env = { ...originalEnv };
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  for (const systemPath of [undefined, APPLE_PATH]) {
    const label = systemPath ? "Apple tools only" : "default PATH";
    describe.skipIf(systemPath !== undefined && !appleSqliteAvailable)(label, () => {
      beforeEach(() => {
        if (systemPath) {
          process.env.PATH = systemPath;
        }
      });

      it("reads a WAL database at rest", async () => {
        const { querySqliteRows } = await import("../src/transcripts-sqlite.js");
        const rows = await querySqliteRows(dbPath, "SELECT key FROM ItemTable;");
        expect(rows).toEqual([{ key: "base" }]);
        if (systemPath) {
          expect(await fs.readdir(path.dirname(dbPath))).toEqual(["state.vscdb"]);
        }
      });

      it("reads commits that are still only in a live WAL", async () => {
        await holdOpen(dbPath, 30, ["INSERT INTO ItemTable VALUES ('live', '2')"]);
        const { querySqliteRows } = await import("../src/transcripts-sqlite.js");
        const rows = await querySqliteRows(dbPath, "SELECT key FROM ItemTable ORDER BY key;");
        expect(rows.map((row) => row.key)).toEqual(["base", "live"]);
      });

      it("writes through the Python runner", async () => {
        const { runSqliteScript, querySqliteRows } = await import("../src/transcripts-sqlite.js");
        await runSqliteScript(dbPath, "BEGIN IMMEDIATE;\nINSERT INTO ItemTable VALUES ('new', '3');\nCOMMIT;\n");
        const rows = await querySqliteRows(dbPath, "SELECT key FROM ItemTable ORDER BY key;");
        expect(rows.map((row) => row.key)).toEqual(["base", "new"]);
      });

      it("exports store.db messages that are still only in the WAL", async () => {
        await holdOpen(dbPath, 30, ["INSERT INTO ItemTable VALUES ('unmerged', '4')"]);
        const { readStoreDbSnapshot } = await import("../src/chat-store-files.js");
        const snapshot = await readStoreDbSnapshot(dbPath);
        expect(snapshot.warning).toBeUndefined();
        const exportedPath = path.join(tmpRoot, "exported.db");
        await fs.writeFile(exportedPath, snapshot.content);
        const { querySqliteRows } = await import("../src/transcripts-sqlite.js");
        const rows = await querySqliteRows(exportedPath, "SELECT key FROM ItemTable ORDER BY key;");
        expect(rows.map((row) => row.key)).toEqual(["base", "unmerged"]);
      });

      it("hydrates the golden store template", async () => {
        const { hydrateGoldenStoreTemplate } = await import("../src/store-template-hydrate.js");
        const outputPath = path.join(tmpRoot, "chat", "store.db");
        await hydrateGoldenStoreTemplate({
          templatePath,
          outputPath,
          chat: { chat_id: "c1", title: "Title", timestamp: 1, content: [{ role: "user", content: "hi" }] } as never,
        });
        const { querySqliteRows } = await import("../src/transcripts-sqlite.js");
        const rows = await querySqliteRows(outputPath, "SELECT COUNT(*) AS n FROM blobs;");
        expect(Number(rows[0]?.n)).toBeGreaterThan(0);
      });

      it("runs the bundled Python store helpers", async () => {
        const storePath = path.join(tmpRoot, "store.db");
        await fs.copyFile(templatePath, storePath);
        const { stdout } = await execFileAsync(
          "python3",
          [
            "-c",
            [
              "import sys",
              "from pathlib import Path",
              "sys.path.insert(0, sys.argv[1])",
              "from cursor_chat_io_common import count_store_db_blobs, decode_store_db_index",
              "p = Path(sys.argv[2])",
              "print(count_store_db_blobs(p), decode_store_db_index(p.read_bytes()).get('error'))",
            ].join("\n"),
            path.join(repoRoot, "resources", "transport-chat", "scripts"),
            storePath,
          ],
          { env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } }
        );
        expect(stdout.trim()).toBe("0 None");
      });
    });
  }

  it("waits for a short lock instead of failing the read", async () => {
    await holdOpen(dbPath, 1.5, ["PRAGMA locking_mode=EXCLUSIVE", "PRAGMA journal_mode=DELETE", "BEGIN EXCLUSIVE"]);
    const { querySqliteRows } = await import("../src/transcripts-sqlite.js");
    const rows = await querySqliteRows(dbPath, "SELECT key FROM ItemTable;");
    expect(rows).toEqual([{ key: "base" }]);
  });

  it("retries a write after the busy timeout expires", async () => {
    await holdOpen(dbPath, 6.5, ["BEGIN IMMEDIATE"]);
    const { runSqliteScript, querySqliteRows } = await import("../src/transcripts-sqlite.js");
    await runSqliteScript(dbPath, "BEGIN IMMEDIATE;\nINSERT INTO ItemTable VALUES ('retried', '5');\nCOMMIT;\n");
    const rows = await querySqliteRows(dbPath, "SELECT key FROM ItemTable ORDER BY key;");
    expect(rows.map((row) => row.key)).toEqual(["base", "retried"]);
  }, 30_000);

  it("retries reads on lock errors reported through stderr", async () => {
    const { querySqliteRowsImpl } = await import("../src/transcripts-sqlite.js");
    const runQuery = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error("Command failed with exit code 1"), { stderr: "database is locked" })
      )
      .mockResolvedValue({ stdout: '[{"n":1}]', stderr: "" });
    await expect(querySqliteRowsImpl(runQuery, dbPath, "SELECT 1", { retries: 2 })).resolves.toEqual([{ n: 1 }]);
    expect(runQuery).toHaveBeenCalledTimes(2);
  });

  it("replacing store.db discards the old WAL so the imported chat wins", async () => {
    const storePath = path.join(tmpRoot, "chats", "store.db");
    await fs.mkdir(path.dirname(storePath), { recursive: true });
    const livePath = path.join(tmpRoot, "live.db");
    await createWalDb(livePath);
    await holdOpen(livePath, 30, ["UPDATE ItemTable SET key = 'old-chat'"]);
    await fs.copyFile(livePath, storePath);
    await fs.copyFile(`${livePath}-wal`, `${storePath}-wal`);

    const { applyRestoreOperations } = await import("../src/transcripts-import-plan.js");
    const content = await fs.readFile(dbPath);
    const context = { globalStorageUri: { fsPath: path.join(tmpRoot, "ext") }, globalState: { get: () => undefined } };
    const outcome = await applyRestoreOperations(
      context as never,
      [{ absolutePath: storePath, content, checksum: "", syncKey: "", kind: "store" }],
      { appendLine: () => undefined } as never
    );

    expect(outcome).toEqual({ ok: true, writtenCount: 1 });
    const { querySqliteRows } = await import("../src/transcripts-sqlite.js");
    expect(await querySqliteRows(storePath, "SELECT key FROM ItemTable;")).toEqual([{ key: "base" }]);
    const backupsRoot = path.join(tmpRoot, "ext", "backups");
    const [backupDir] = await fs.readdir(backupsRoot);
    const backups = await fs.readdir(path.join(backupsRoot, backupDir!));
    expect(backups.some((name) => name.endsWith("store.db-wal"))).toBe(true);
  });

  it("never copies a backup over a live state.vscdb after a failed merge", async () => {
    await holdOpen(dbPath, 60, [
      "INSERT INTO ItemTable VALUES ('composer.composerHeaders', '{\"allComposers\":[]}')",
      "CREATE TRIGGER reject BEFORE UPDATE ON ItemTable BEGIN SELECT RAISE(ABORT, 'rejected'); END",
    ]);
    const { mtimeNs: mtimeBefore } = await fs.stat(dbPath, { bigint: true });
    const { applySidebarStateRestoration } = await import("../src/transcripts-import-sidebar.js");
    const payload = {
      conversationId: "c1",
      stateDbPath: dbPath,
      composerHeaders: { allComposers: [{ composerId: "c1", name: "Imported" }] },
    };
    const outcome = await applySidebarStateRestoration(
      { globalStorageUri: { fsPath: path.join(tmpRoot, "ext") } } as never,
      [
        {
          absolutePath: path.join(tmpRoot, "sidebar.json"),
          content: Buffer.from(JSON.stringify(payload)),
          checksum: "",
          syncKey: "",
          kind: "sidebar",
          conversationId: "c1",
        },
      ],
      { appendLine: () => undefined } as never
    );

    expect(outcome.stateDbMerged).toBe(0);
    expect(outcome.warnings.join(" ")).toContain("write failed");
    const { mtimeNs: mtimeAfter } = await fs.stat(dbPath, { bigint: true });
    expect(mtimeAfter).toBe(mtimeBefore);
  });
});

describe("workspace folder identity", () => {
  const originalEnv = { ...process.env };
  let tmpRoot: string;
  let cursorUser: string;

  beforeEach(async () => {
    vi.resetModules();
    tmpRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "cursor-sync-folder-id-")));
    process.env.HOME = tmpRoot;
    delete process.env.CURSOR_DOT_DIR;
    delete process.env.XDG_CONFIG_HOME;
    const { resolveSyncRoots } = await import("../src/paths.js");
    cursorUser = resolveSyncRoots(process.platform).cursorUser;
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  async function registerWorkspace(id: string, folder: string): Promise<void> {
    const dir = path.join(cursorUser, "workspaceStorage", id);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "workspace.json"), JSON.stringify({ folder: pathToFileURL(folder).href }));
  }

  async function expectBothRuntimes(folder: string, storageId: string, cursorFolder: string): Promise<void> {
    const { resolveWorkspaceContext, md5FolderKey } = await import("../src/chat-workspace-context.js");
    const ctx = await resolveWorkspaceContext({ workspaceFolder: folder });
    expect(ctx?.workspaceStorageId).toBe(storageId);
    expect(ctx?.chatsWorkspaceKey).toBe(md5FolderKey(cursorFolder));

    const { stdout } = await execFileAsync(
      "python3",
      [
        "-c",
        [
          "import json, sys",
          "sys.path.insert(0, sys.argv[1])",
          "from cursor_chat_io_common import resolve_workspace_context",
          "ctx = resolve_workspace_context(None, sys.argv[2])",
          "print(json.dumps([ctx.workspace_storage_id, ctx.chats_workspace_key]))",
        ].join("\n"),
        path.join(repoRoot, "resources", "transport-chat", "scripts"),
        folder,
      ],
      { env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } }
    );
    expect(JSON.parse(stdout)).toEqual([ctx?.workspaceStorageId, ctx?.chatsWorkspaceKey]);
  }

  it("keeps a symlinked folder's own key, as with /tmp and /private/tmp", async () => {
    const real = path.join(tmpRoot, "real");
    const link = path.join(tmpRoot, "link");
    await fs.mkdir(real);
    await fs.symlink(real, link);
    await registerWorkspace("ws-link", link);
    await expectBothRuntimes(link, "ws-link", link);
  });

  it("prefers the exact folder over another spelling of the same directory", async () => {
    const real = path.join(tmpRoot, "real");
    const link = path.join(tmpRoot, "link");
    await fs.mkdir(real);
    await fs.symlink(real, link);
    await registerWorkspace("a-link", link);
    await registerWorkspace("b-real", real);
    await expectBothRuntimes(real, "b-real", real);
  });

  it("adopts Cursor's spelling when the folder is reached through a symlink", async () => {
    const real = path.join(tmpRoot, "real");
    const link = path.join(tmpRoot, "link");
    await fs.mkdir(real);
    await fs.symlink(real, link);
    await registerWorkspace("ws-real", real);
    await expectBothRuntimes(link, "ws-real", real);
  });

  it("does not create a database file when the path is missing", async () => {
    const missing = path.join(tmpRoot, "missing-state.vscdb");
    const { querySqliteRows } = await import("../src/transcripts-sqlite.js");
    await expect(querySqliteRows(missing, "PRAGMA user_version;")).rejects.toThrow();
    await expect(fs.access(missing)).rejects.toThrow();
  });

  it("imports the bundled transport_chat entrypoint", async () => {
    await execFileAsync(
      "python3",
      ["-c", "import transport_chat"],
      {
        cwd: path.join(repoRoot, "resources", "transport-chat", "scripts"),
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
      }
    );
  });

  it.skipIf(process.platform !== "darwin")(
    "adopts Cursor spelling when state_db is known and folder casing differs",
    async () => {
      const canon = path.join(tmpRoot, "CaseProj");
      const caller = path.join(tmpRoot, "caseproj");
      await fs.mkdir(canon, { recursive: true });
      const storageId = "ws-state-case";
      await registerWorkspace(storageId, canon);
      const stateDb = path.join(cursorUser, "workspaceStorage", storageId, "state.vscdb");
      await fs.writeFile(stateDb, "");

      const { resolveWorkspaceContext, md5FolderKey } = await import(
        "../src/chat-workspace-context.js"
      );
      const ctx = await resolveWorkspaceContext({
        stateDbPath: stateDb,
        workspaceFolder: caller,
      });
      const resolvedCanon = path.resolve(canon);
      expect(ctx?.chatsWorkspaceKey).toBe(md5FolderKey(resolvedCanon));

      const { stdout } = await execFileAsync(
        "python3",
        [
          "-c",
          [
            "import json, sys",
            "from pathlib import Path",
            "sys.path.insert(0, sys.argv[1])",
            "from cursor_chat_io_common import resolve_workspace_context",
            "ctx = resolve_workspace_context(Path(sys.argv[2]), sys.argv[3])",
            "print(json.dumps(ctx.chats_workspace_key if ctx else None))",
          ].join("\n"),
          path.join(repoRoot, "resources", "transport-chat", "scripts"),
          stateDb,
          caller,
        ],
        { env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } }
      );
      expect(JSON.parse(stdout)).toBe(ctx?.chatsWorkspaceKey);
    }
  );

  it("matches case and Unicode variants only when the volume treats them as one folder", async (testContext) => {
    const opened = path.join(tmpRoot, "Caf\u00e9-Repo");
    const variant = path.join(tmpRoot, "cafe\u0301-repo");
    await fs.mkdir(opened);
    if (!existsSync(variant)) {
      testContext.skip();
    }
    await registerWorkspace("ws-case", opened);
    await expectBothRuntimes(variant, "ws-case", opened);
  });
});
