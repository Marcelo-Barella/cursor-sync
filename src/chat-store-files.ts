import * as fs from "node:fs/promises";
import * as path from "node:path";
import { systemTmpDir } from "./os-runtime.js";
import { backupSqliteDb, sqliteWalHasContent } from "./transcripts-sqlite.js";

export interface StoreDbSnapshot {
  content: Buffer;
  warning?: string;
}

export function storeDbSidecarPaths(storeDbPath: string): string[] {
  return [`${storeDbPath}-wal`, `${storeDbPath}-shm`];
}

/** A leftover WAL is replayed over a replaced store.db and brings the old chat back. */
export async function removeStoreDbSidecars(storeDbPath: string): Promise<void> {
  for (const sidecarPath of storeDbSidecarPaths(storeDbPath)) {
    await fs.rm(sidecarPath, { force: true });
  }
}

const STORE_DB_OPEN_WAL_MESSAGE =
  "Chat store.db has unmerged changes and may still be open in Cursor. Close the chat or quit Cursor, then retry.";

export async function storeDbOpenWalBlockedMessage(
  storeDbPath: string
): Promise<string | undefined> {
  if (!(await sqliteWalHasContent(storeDbPath))) {
    return undefined;
  }
  const tmpDir = await fs.mkdtemp(path.join(systemTmpDir(), "cursor-sync-store-guard-"));
  const tmpPath = path.join(tmpDir, "store.db");
  try {
    await backupSqliteDb(storeDbPath, tmpPath);
    return undefined;
  } catch {
    return STORE_DB_OPEN_WAL_MESSAGE;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

export async function writeStoreDbReplacing(
  storeDbPath: string,
  content: Buffer
): Promise<void> {
  await fs.mkdir(path.dirname(storeDbPath), { recursive: true });
  const tmpPath = `${storeDbPath}.replace.tmp`;
  await fs.writeFile(tmpPath, content);
  await fs.rename(tmpPath, storeDbPath);
  await removeStoreDbSidecars(storeDbPath);
}

export async function readStoreDbSnapshot(storeDbPath: string): Promise<StoreDbSnapshot> {
  if (!(await sqliteWalHasContent(storeDbPath))) {
    return { content: await fs.readFile(storeDbPath) };
  }
  const tmpDir = await fs.mkdtemp(path.join(systemTmpDir(), "cursor-sync-store-"));
  const tmpPath = path.join(tmpDir, "store.db");
  try {
    await backupSqliteDb(storeDbPath, tmpPath);
    return { content: await fs.readFile(tmpPath) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      content: await fs.readFile(storeDbPath),
      warning: `store.db has unmerged recent changes that could not be read; the newest messages may be missing. Close the chat or quit Cursor and export again. (${message})`,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}
