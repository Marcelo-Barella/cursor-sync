import * as fs from "node:fs/promises";
import * as path from "node:path";
import type * as vscode from "vscode";
import { isWin32Platform } from "./os-runtime.js";
import { resolveSyncRoots } from "./paths.js";
import { resolveSyncRootsRealpaths, assertContainedSyncPath } from "./app-config-sync-path-safety.js";
import type { PullJournal, PullJournalEntry } from "./app-config-pull-journal.js";

export interface JournalValidationResult {
  ok: boolean;
  reason?: string;
}

function resolvedPathsEqual(a: string, b: string): boolean {
  const left = path.resolve(a);
  const right = path.resolve(b);
  return isWin32Platform()
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

function pathIsUnderDir(filePath: string, dirPath: string): boolean {
  const file = path.resolve(filePath);
  const dir = path.resolve(dirPath);
  const dirPrefix = dir.endsWith(path.sep) ? dir : `${dir}${path.sep}`;
  if (isWin32Platform()) {
    const fileNorm = file.toLowerCase();
    const prefixNorm = dirPrefix.toLowerCase();
    return fileNorm === dir.toLowerCase() || fileNorm.startsWith(prefixNorm);
  }
  return file === dir || file.startsWith(dirPrefix);
}

export function expectedBackupDirForJournal(
  context: vscode.ExtensionContext,
  journalId: string
): string {
  return path.join(
    context.globalStorageUri.fsPath,
    "backups",
    `app-config-pull-${journalId}`
  );
}

export async function validatePullJournalForReplay(
  context: vscode.ExtensionContext,
  journal: PullJournal
): Promise<JournalValidationResult> {
  if (!journal.id || journal.id.length < 8) {
    return { ok: false, reason: "invalid journal id" };
  }
  const expectedBackup = expectedBackupDirForJournal(context, journal.id);
  const backupReal = path.resolve(journal.backupDir);
  if (!resolvedPathsEqual(backupReal, expectedBackup)) {
    return { ok: false, reason: "backupDir does not match configured storage" };
  }
  if (journal.resolvedRoots) {
    const roots = resolveSyncRoots();
    const current = await resolveSyncRootsRealpaths(roots);
    if (
      path.resolve(journal.resolvedRoots.cursorUser) !== path.resolve(current.cursorUser) ||
      path.resolve(journal.resolvedRoots.dotCursor) !== path.resolve(current.dotCursor)
    ) {
      return { ok: false, reason: "journal roots do not match current sync roots" };
    }
  }

  const resolved = await resolveSyncRootsRealpaths(resolveSyncRoots());

  for (const entry of journal.entries) {
    if (path.isAbsolute(entry.backupPath ?? "") && entry.backupPath) {
      if (!pathIsUnderDir(entry.backupPath, expectedBackup)) {
        return { ok: false, reason: "absolute backup path outside journal backup dir" };
      }
    }
    if (entry.backupPath) {
      const base = path.basename(entry.backupPath);
      const joined = path.join(expectedBackup, base);
      if (!resolvedPathsEqual(entry.backupPath, joined)) {
        return { ok: false, reason: "backup path escapes journal backup dir" };
      }
      if (!entry.createdByPull) {
        try {
          await fs.access(entry.backupPath);
        } catch {
          return { ok: false, reason: "backup file missing" };
        }
      }
    }
    try {
      await assertContainedSyncPath(entry.absolutePath, entry.syncKey, resolved);
    } catch {
      return { ok: false, reason: `entry outside sync root: ${entry.syncKey}` };
    }
  }

  return { ok: true };
}

export function entryMatchesRemoteOrPrePull(
  entry: PullJournalEntry,
  currentChecksum: string
): boolean {
  if (entry.wroteChecksum && currentChecksum === entry.wroteChecksum) {
    return true;
  }
  if (currentChecksum === entry.expectedChecksum) {
    return true;
  }
  return false;
}
