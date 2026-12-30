import { describe, expect, it } from "vitest";
import { decideSyncKey } from "../src/app-storage-sync-decisions.js";
import type { LocalConfigFileScan } from "../src/app-config-local-scan.js";

const KEY = "cursor-user/settings.json";

function scanWith(checksums: Record<string, string>): LocalConfigFileScan {
  return {
    checksums,
    unreadableKeys: new Set(),
    excludedKeys: new Set(),
    oversizeKeys: new Set(),
    symlinkKeys: new Set(),
    underSymlinkedDirKeys: new Set(),
    symlinkedFolderLabels: {},
    enoentKeys: new Set(),
    provablyAbsentKeys: new Set(),
    skippedUnknownKeys: new Set(),
    untrackedKeys: new Set(),
    absentEligibleKeys: new Set(),
    deletesAllowed: true,
    enumeratedCount: 1,
    rootsHealthy: true,
    trackingScopeMismatch: false,
    deleteBlockedRootPrefixes: new Set(),
  };
}

const baseline = {
  schemaVersion: 1 as const,
  accountKey: "acct",
  destination: "cursor-sync-storage" as const,
  remoteUpdatedAt: "2026-01-01T00:00:00.000Z",
  localChecksums: { [KEY]: "remote-a" },
  remoteChecksums: { [KEY]: "remote-a" },
};

describe("kept-local pull decline blocks silent Sync Now push", () => {
  it("returns conflict when local edit was kept against the current remote version", () => {
    const decision = decideSyncKey({
      syncKey: KEY,
      scan: scanWith({ [KEY]: "local-b" }),
      baseline,
      curLocal: "local-b",
      curRemote: "remote-a",
      declines: { pullOverwriteRemoteChecksum: "remote-a" },
    });
    expect(decision.action).toBe("conflict");
  });

  it("stays push when there is no pull decline", () => {
    const decision = decideSyncKey({
      syncKey: KEY,
      scan: scanWith({ [KEY]: "local-b" }),
      baseline,
      curLocal: "local-b",
      curRemote: "remote-a",
    });
    expect(decision.action).toBe("push");
  });

  it("stays push when the decline was recorded against an older remote version", () => {
    const decision = decideSyncKey({
      syncKey: KEY,
      scan: scanWith({ [KEY]: "local-b" }),
      baseline,
      curLocal: "local-b",
      curRemote: "remote-a",
      declines: { pullOverwriteRemoteChecksum: "remote-old" },
    });
    expect(decision.action).toBe("push");
  });
});
