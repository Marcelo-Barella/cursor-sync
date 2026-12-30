import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";
import { computeChecksum } from "../src/packaging.js";
import {
  APP_STORAGE_BASELINE_SCHEMA_VERSION,
  classifyAppStorageKeys,
  loadAppStorageBaseline,
  saveAppStorageBaseline,
} from "../src/app-storage-baseline.js";

const SYNC_KEY = "cursor-user/settings.json";
const REMOTE_BODY = Buffer.from('{"remote":true}');
const EDITED_BODY = Buffer.from('{"edited":true}');
const REMOTE_CHK = computeChecksum(REMOTE_BODY);
const EDITED_CHK = computeChecksum(EDITED_BODY);
const REMOTE2_BODY = Buffer.from('{"remote":"v2"}');
const REMOTE2_CHK = computeChecksum(REMOTE2_BODY);
const PYC_KEY = "dot-cursor/skills/transport-chat/scripts/__pycache__/cursor_chat_io.cpython-313.pyc";
const PYC_PATH = "/tmp/dot-cursor/skills/transport-chat/scripts/__pycache__/cursor_chat_io.cpython-313.pyc";
const PYC_BODY = Buffer.from("bytecode-from-machine-a");
const showQuickPickMock = vi.hoisted(() => vi.fn());
const safeModeRef = vi.hoisted(() => ({ value: true }));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  return {
    ...actual,
    workspace: {
      ...actual.workspace,
      getConfiguration: () => ({
        get: <T>(key: string, defaultValue?: T) => {
          if (key === "appApiUrl") return "http://localhost:8100" as T;
          if (key === "syncProfileName") return "default" as T;
          if (key === "safeMode") return safeModeRef.value as T;
          return defaultValue;
        },
      }),
    },
    window: {
      ...actual.window,
      showErrorMessage: vi.fn(),
      showInformationMessage: vi.fn(),
      showWarningMessage: vi.fn(),
      showQuickPick: showQuickPickMock,
    },
  };
});

const addSyncHistoryEntryMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const executePullMock = vi.hoisted(() => vi.fn().mockResolvedValue({ status: "success" }));
const executePushMock = vi.hoisted(() => vi.fn().mockResolvedValue(true));

vi.mock("../src/diagnostics.js", () => ({
  getLogger: () => ({ appendLine: vi.fn() }),
  addSyncHistoryEntry: addSyncHistoryEntryMock,
}));

vi.mock("../src/pull.js", () => ({ executePull: executePullMock }));
vi.mock("../src/push.js", () => ({ executePush: executePushMock }));

const applySyncedExtensionListMock = vi.hoisted(() => vi.fn());

vi.mock("../src/extensions.js", () => ({
  generateExtensionsJson: () => "[]",
  applySyncedExtensionList: applySyncedExtensionListMock,
}));

vi.mock("../src/paths.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/paths.js")>();
  const { PATHS_MOCK_USER_LABELS } = await import("./paths-mock-labels.js");
  return {
    ...actual,
    ...PATHS_MOCK_USER_LABELS,
    listSymlinkSyncKeysUnderRoots: async () => [],
    resolveSyncRoots: () => ({
      cursorUser: "/tmp/cursor-user",
      dotCursor: "/tmp/dot-cursor",
    }),
    syncKeyToAbsolutePath: (syncKey: string) =>
      syncKey === SYNC_KEY
        ? "/tmp/cursor-user/settings.json"
        : syncKey === PYC_KEY
          ? PYC_PATH
          : syncKey === "cursor-user/keybindings.json"
            ? "/tmp/cursor-user/keybindings.json"
            : undefined,
    enumerateSyncFiles: async () => [
      { absolutePath: "/tmp/cursor-user/settings.json", relativeSyncKey: SYNC_KEY },
    ],
    getSyncEnumerationConfig: () => ({
      enabledPaths: ["settings.json"],
      excludeGlobs: [],
      maxFileSizeKB: 512,
      maxBytes: 512 * 1024,
      cursorUserGlobs: ["settings.json"],
      dotCursorGlobs: [],
    }),
    isSyncKeyExcludedByConfig: () => false,
  };
});

const scanLocalAppConfigFilesMock = vi.hoisted(() => vi.fn());

vi.mock("../src/app-config-local-scan.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/app-config-local-scan.js")>();
  return { ...actual, scanLocalAppConfigFiles: scanLocalAppConfigFilesMock };
});

vi.mock("../src/app-config-disk-probe.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/app-config-disk-probe.js")>();
  return {
    ...actual,
    scanWithDiskProbes: async (
      _ctx: unknown,
      scan: import("../src/app-config-local-scan.js").LocalConfigFileScan
    ) => scan,
    writeFileWithoutFollow: writeWithoutFollowMock,
  };
});

vi.mock("../src/app-config-sync-path-safety.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/app-config-sync-path-safety.js")>();
  return {
    ...actual,
    assertSafePullTarget: vi.fn().mockResolvedValue(undefined),
    resolveSyncRootsRealpaths: vi.fn().mockImplementation(async (roots: { cursorUser: string; dotCursor: string }) => ({
      cursorUser: { rootPath: roots.cursorUser, rootReal: roots.cursorUser },
      dotCursor: { rootPath: roots.dotCursor, rootReal: roots.dotCursor },
    })),
  };
});

vi.mock("../src/rollback.js", () => ({
  createBackup: async () => ({ entries: [], failedPaths: [] }),
  rollbackFromBackup: async () => {},
  pruneOldBackups: async () => {},
}));

const diskStore = vi.hoisted(() => new Map<string, Buffer>());
const writeWithoutFollowMock = vi.hoisted(() =>
  vi.fn(async (absolutePath: string, content: Buffer) => {
    diskStore.set(String(absolutePath), content);
  })
);
const writeFileMock = vi.hoisted(() =>
  vi.fn().mockImplementation(async (p: string, data: string | Buffer) => {
    diskStore.set(String(p), Buffer.isBuffer(data) ? data : Buffer.from(data));
  })
);
const readFileMock = vi.hoisted(() =>
  vi.fn().mockImplementation(async (p: string) => {
    const key = String(p);
    if (key.endsWith("settings.json")) {
      return EDITED_BODY;
    }
    const hit = diskStore.get(key);
    if (hit) {
      return hit;
    }
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  })
);

vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  writeFile: writeFileMock,
  readFile: readFileMock,
  rename: vi.fn().mockResolvedValue(undefined),
}));

const getAppSessionMock = vi.hoisted(() => vi.fn());
const putR2ObjectMock = vi.hoisted(() => vi.fn());
const getR2ObjectMock = vi.hoisted(() => vi.fn());
const getR2StorageCredentialsMock = vi.hoisted(() => vi.fn());
const putEncryptedR2ObjectMock = vi.hoisted(() => vi.fn());
const putConfigsManifestWithRetryMock = vi.hoisted(() => vi.fn());
const fetchConfigsApiMock = vi.hoisted(() => vi.fn());
const getEncryptedR2ObjectMock = vi.hoisted(() => vi.fn());

const decryptManifestPayloadMock = vi.hoisted(() => vi.fn());

vi.mock("../src/app-auth.js", () => ({
  getAppSession: getAppSessionMock,
  clearAppSession: vi.fn(async () => {
    getAppSessionMock.mockResolvedValue(undefined);
    return true;
  }),
  clearAppSessionForLogout: vi.fn(async () => {
    getAppSessionMock.mockResolvedValue(undefined);
    return true;
  }),
  clearPersistedAuthHandoff: vi.fn(async () => {}),
}));
vi.mock("../src/config/urls.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/config/urls.js")>();
  return { ...actual, getAppApiUrl: () => "http://localhost:8100" };
});
vi.mock("../src/app-session-identity.js", () => ({
  appStorageAccountKey: (session: string) =>
    session === "jwt-user-2" ? "acct-user-2" : "acct-test",
  resolveAppSessionEmail: () => undefined,
}));
vi.mock("../src/app-r2-storage.js", () => ({
  getR2StorageCredentials: getR2StorageCredentialsMock,
  putR2Object: putR2ObjectMock,
  getR2Object: getR2ObjectMock,
  deleteR2Object: vi.fn(),
}));

vi.mock("../src/e2e/gate.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/e2e/gate.js")>();
  return {
    ...actual,
    requireE2eUnlocked: vi.fn().mockResolvedValue({
      ok: true,
      kind: "dek",
      userId: "user-1",
      keyVersion: 1,
      dek: Buffer.alloc(32, 2),
    }),
  };
});

vi.mock("../src/e2e/r2-storage.js", () => ({
  putEncryptedR2Object: putEncryptedR2ObjectMock,
  getEncryptedR2Object: getEncryptedR2ObjectMock,
}));

vi.mock("../src/e2e/configs-sync.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/e2e/configs-sync.js")>();
  return {
    ...actual,
    fetchConfigsApi: fetchConfigsApiMock,
    putConfigsManifestWithRetry: putConfigsManifestWithRetryMock,
    decryptManifestPayload: decryptManifestPayloadMock,
  };
});

vi.mock("../src/e2e/migration.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/e2e/migration.js")>();
  return {
    ...actual,
    loadMigrationState: vi.fn().mockResolvedValue(undefined),
    saveMigrationState: vi.fn().mockResolvedValue(undefined),
    tryCompleteMigration: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock("../src/e2e/app-storage-cleanup.js", () => ({
  runAppStorageLegacyCleanup: vi.fn().mockResolvedValue({ kind: "skipped" }),
}));

vi.mock("../src/e2e/legacy-cleanup.js", () => ({
  legacyPlaintextKeysFromConfigsResponse: vi.fn().mockReturnValue([]),
}));

function remotePayload(checksum: string) {
  return {
    schemaVersion: 1,
    manifest: {
      schemaVersion: 1,
      syncProfileName: "default",
      createdAt: "2026-01-01T00:00:00.000Z",
      sourceMachineId: "machine",
      sourceOS: "linux",
      files: {
        [SYNC_KEY]: { checksum, sizeBytes: REMOTE_BODY.length },
      },
    },
    files: {
      [SYNC_KEY]: {
        content: REMOTE_BODY.toString("base64"),
        encoding: "base64",
      },
    },
  };
}

function makeContext(): vscode.ExtensionContext {
  const baselineStore: Record<string, unknown> = {};
  return {
    globalStorageUri: { fsPath: "/tmp/cursor-sync-f3x" },
    globalState: {
      get: (key: string) => baselineStore[key],
      update: async (key: string, value: unknown) => {
        baselineStore[key] = value;
      },
    },
    secrets: { get: async () => undefined, store: async () => {}, delete: async () => {} },
  } as unknown as vscode.ExtensionContext;
}

async function seedBaseline(context: vscode.ExtensionContext): Promise<void> {
  await saveAppStorageBaseline(context, {
    schemaVersion: APP_STORAGE_BASELINE_SCHEMA_VERSION,
    accountKey: "acct-test",
    destination: "cursor-sync-storage",
    remoteUpdatedAt: "2026-01-01T00:00:00.000Z",
    localChecksums: { [SYNC_KEY]: REMOTE_CHK },
    remoteChecksums: { [SYNC_KEY]: REMOTE_CHK },
  });
}

describe("staging.36 F3-X decline pull then Sync Now conflict", () => {
  beforeEach(async () => {
    vi.resetModules();
    diskStore.clear();
    safeModeRef.value = true;
    showQuickPickMock.mockReset();
    decryptManifestPayloadMock.mockReset();
    applySyncedExtensionListMock.mockReset().mockResolvedValue(undefined);
    putR2ObjectMock.mockReset().mockResolvedValue(200);
    putEncryptedR2ObjectMock.mockReset().mockResolvedValue(undefined);
    putConfigsManifestWithRetryMock.mockReset().mockResolvedValue({
      manifestVersion: 1,
      manifestCiphertext: "c2VFMQ==",
      payload: null,
      updated_at: "2026-01-02T00:00:00.000Z",
    });
    getR2ObjectMock.mockReset().mockResolvedValue(REMOTE_BODY);
    getEncryptedR2ObjectMock.mockReset().mockResolvedValue(REMOTE_BODY);
    getAppSessionMock.mockResolvedValue("jwt");
    getR2StorageCredentialsMock.mockResolvedValue({
      endpoint: "https://example.r2.cloudflarestorage.com",
      bucket: "sync-bucket",
      region: "auto",
      prefix: "users/user-1/",
      accessKeyId: "AKIA",
      secretAccessKey: "secret",
      sessionToken: "session-token",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    putR2ObjectMock.mockResolvedValue(200);
    getR2ObjectMock.mockResolvedValue(REMOTE_BODY);
    scanLocalAppConfigFilesMock.mockReset();
    scanLocalAppConfigFilesMock.mockResolvedValue({
      checksums: { [SYNC_KEY]: EDITED_CHK },
      unreadableKeys: new Set(),
      excludedKeys: new Set(),
      oversizeKeys: new Set(),
      symlinkKeys: new Set(),
      underSymlinkedDirKeys: new Set(),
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
    });
    const { mockFetchJsonResponse } = await import("./mock-fetch-json.js");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        mockFetchJsonResponse({
          payload: remotePayload(REMOTE_CHK),
          updated_at: "2026-01-01T00:00:00.000Z",
        })
      )
    );
    readFileMock.mockImplementation(async (p: string) => {
      const key = String(p);
      if (key.endsWith("settings.json")) {
        return diskStore.get(key) ?? EDITED_BODY;
      }
      const hit = diskStore.get(key);
      if (hit) {
        return hit;
      }
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("safeMode true: decline overwrite, baseline unchanged, Sync Now reports conflict, manual push uploads edit, then remote drift is conflict", async () => {
    const ctx = makeContext();
    await seedBaseline(ctx);

    fetchConfigsApiMock.mockReset().mockResolvedValue({
      manifestVersion: 0,
      manifestCiphertext: null,
      payload: remotePayload(REMOTE_CHK),
      updated_at: "2026-01-01T00:00:00.000Z",
    });

    showQuickPickMock.mockImplementation(async (items: { label: string; picked?: boolean }[]) => {
      expect(items).toHaveLength(1);
      expect(items[0]?.label).toBe(SYNC_KEY);
      expect(items[0]?.picked).toBe(false);
      return [];
    });

    const { executePullAppConfigs } = await import("../src/app-configs.js");
    const pullStatus = await executePullAppConfigs(ctx, { trigger: "manual" });
    expect(pullStatus).toBe("success");
    const settingsWrites = writeFileMock.mock.calls.filter((c) =>
      String(c[0]).endsWith("settings.json")
    );
    expect(settingsWrites).toHaveLength(0);

    const afterPull = await loadAppStorageBaseline(ctx, "acct-test", "cursor-sync-storage");
    expect(afterPull?.localChecksums[SYNC_KEY]).toBe(REMOTE_CHK);

    const { determineAppStorageSyncAction, executePushAppConfigs } = await import(
      "../src/app-configs.js"
    );
    const plan = await determineAppStorageSyncAction(ctx, { trigger: "syncNow" });
    expect(plan.action).toBe("conflict");
    if (plan.action === "conflict") {
      expect(plan.keys).toContain(SYNC_KEY);
    }

    fetchConfigsApiMock.mockResolvedValue({
      manifestVersion: 0,
      manifestCiphertext: null,
      payload: remotePayload(REMOTE_CHK),
      updated_at: "2026-01-01T00:00:00.000Z",
    });

    const { packageFiles } = await import("../src/packaging.js");
    vi.spyOn(await import("../src/packaging.js"), "packageFiles").mockResolvedValue({
      skipped: [],
      packaged: new Map([
        [
          SYNC_KEY,
          { content: EDITED_BODY.toString("utf8"), checksum: EDITED_CHK, sizeBytes: EDITED_BODY.length },
        ],
      ]),
      manifest: remotePayload(EDITED_CHK).manifest,
    } as Awaited<ReturnType<typeof packageFiles>>);

    const pushOk = await executePushAppConfigs(ctx, { trigger: "manual" });
    expect(pushOk).toBe(true);
    expect(putEncryptedR2ObjectMock).toHaveBeenCalled();
    expect(putConfigsManifestWithRetryMock).toHaveBeenCalled();

    const afterPush = await loadAppStorageBaseline(ctx, "acct-test", "cursor-sync-storage");
    expect(afterPush?.localChecksums[SYNC_KEY]).toBe(EDITED_CHK);
    expect(afterPush?.remoteChecksums[SYNC_KEY]).toBe(EDITED_CHK);

    const EDITED2_BODY = Buffer.from('{"edited":"v2"}');
    const EDITED2_CHK = computeChecksum(EDITED2_BODY);

    fetchConfigsApiMock.mockResolvedValue({
      manifestVersion: 0,
      manifestCiphertext: null,
      payload: remotePayload(REMOTE2_CHK),
      updated_at: "2026-01-02T00:00:00.000Z",
    });
    getEncryptedR2ObjectMock.mockResolvedValue(REMOTE2_BODY);
    scanLocalAppConfigFilesMock.mockResolvedValue({
      checksums: { [SYNC_KEY]: EDITED2_CHK },
      unreadableKeys: new Set(),
      excludedKeys: new Set(),
      oversizeKeys: new Set(),
      symlinkKeys: new Set(),
      underSymlinkedDirKeys: new Set(),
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
    });

    const conflictPlan = await determineAppStorageSyncAction(ctx, { trigger: "syncNow" });
    expect(conflictPlan.action).toBe("conflict");
    const classified = classifyAppStorageKeys(
      { [SYNC_KEY]: EDITED2_CHK },
      { [SYNC_KEY]: REMOTE2_CHK },
      afterPush!
    );
    expect(classified.conflictKeys).toContain(SYNC_KEY);
  });

  it("safeMode false: manual pull overwrites without picker", async () => {
    vi.resetModules();
    safeModeRef.value = false;
    const ctx = makeContext();
    await saveAppStorageBaseline(ctx, {
      schemaVersion: APP_STORAGE_BASELINE_SCHEMA_VERSION,
      accountKey: "acct-test",
      destination: "cursor-sync-storage",
      remoteUpdatedAt: "2026-01-01T00:00:00.000Z",
      localChecksums: { [SYNC_KEY]: EDITED_CHK },
      remoteChecksums: { [SYNC_KEY]: EDITED_CHK },
    });

    fetchConfigsApiMock.mockReset().mockResolvedValue({
      manifestVersion: 0,
      manifestCiphertext: null,
      payload: remotePayload(REMOTE_CHK),
      updated_at: "2026-01-02T00:00:00.000Z",
    });
    getEncryptedR2ObjectMock.mockReset().mockResolvedValue(REMOTE_BODY);

    writeWithoutFollowMock.mockClear();
    const { executePullAppConfigs } = await import("../src/app-configs.js");
    const status = await executePullAppConfigs(ctx, { trigger: "manual" });
    expect(status).toBe("success");
    expect(showQuickPickMock).not.toHaveBeenCalled();
    expect(writeWithoutFollowMock).toHaveBeenCalledWith(
      "/tmp/cursor-user/settings.json",
      REMOTE_BODY,
      expect.objectContaining({ syncKey: SYNC_KEY })
    );
    expect(diskStore.get("/tmp/cursor-user/settings.json")?.equals(REMOTE_BODY)).toBe(true);
    const afterPull = await loadAppStorageBaseline(ctx, "acct-test", "cursor-sync-storage");
    expect(afterPull?.remoteChecksums[SYNC_KEY]).toBe(REMOTE_CHK);
  });

  it("F7: remote .pyc from an older push never reaches the storage pull picker or disk, and the picker uses the shared placeholder", async () => {
    const ctx = makeContext();
    await saveAppStorageBaseline(ctx, {
      schemaVersion: APP_STORAGE_BASELINE_SCHEMA_VERSION,
      accountKey: "acct-test",
      destination: "cursor-sync-storage",
      remoteUpdatedAt: "2026-01-01T00:00:00.000Z",
      localChecksums: { [SYNC_KEY]: REMOTE_CHK, [PYC_KEY]: "old-bytecode" },
      remoteChecksums: { [SYNC_KEY]: REMOTE_CHK, [PYC_KEY]: "old-bytecode" },
    });
    const base = remotePayload(REMOTE2_CHK);
    const payload = {
      ...base,
      manifest: {
        ...base.manifest,
        files: {
          ...base.manifest.files,
          [PYC_KEY]: { checksum: computeChecksum(PYC_BODY), sizeBytes: PYC_BODY.length },
        },
      },
      files: {
        ...base.files,
        [PYC_KEY]: { content: PYC_BODY.toString("base64"), encoding: "base64" },
      },
    };
    fetchConfigsApiMock.mockReset().mockResolvedValue({
      manifestVersion: 0,
      manifestCiphertext: null,
      payload,
      updated_at: "2026-01-02T00:00:00.000Z",
    });
    getEncryptedR2ObjectMock.mockImplementation(
      async (_creds: unknown, _dek: Buffer, _userId: string, _keyVersion: number, key: string) =>
        String(key).includes("__pycache__") ? PYC_BODY : REMOTE2_BODY
    );
    scanLocalAppConfigFilesMock.mockResolvedValue({
      ...(await scanLocalAppConfigFilesMock()),
      checksums: { [SYNC_KEY]: REMOTE_CHK },
    });
    readFileMock.mockImplementation(async (p: string) => {
      if (String(p).endsWith("settings.json")) {
        return diskStore.get(String(p)) ?? REMOTE_BODY;
      }
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
    showQuickPickMock.mockImplementation(async (items: unknown[]) => items);
    writeWithoutFollowMock.mockClear();

    const { executePullAppConfigs } = await import("../src/app-configs.js");
    const { PULL_OVERWRITE_PICKER_PLACEHOLDER } = await import(
      "../src/sync-generated-artifacts.js"
    );
    await executePullAppConfigs(ctx, { trigger: "manual" });

    expect(showQuickPickMock).toHaveBeenCalledTimes(1);
    const [items, options] = showQuickPickMock.mock.calls[0] as [
      Array<{ label: string }>,
      { placeHolder?: string },
    ];
    expect(items.map((item) => item.label)).toEqual([SYNC_KEY]);
    expect(options.placeHolder).toBe(PULL_OVERWRITE_PICKER_PLACEHOLDER);
    expect(writeWithoutFollowMock.mock.calls.some((c) => String(c[0]) === PYC_PATH)).toBe(false);

    const classified = classifyAppStorageKeys(
      { [SYNC_KEY]: REMOTE_CHK },
      { [SYNC_KEY]: REMOTE_CHK, [PYC_KEY]: computeChecksum(PYC_BODY) },
      {
        schemaVersion: APP_STORAGE_BASELINE_SCHEMA_VERSION,
        accountKey: "acct-test",
        destination: "cursor-sync-storage",
        remoteUpdatedAt: "2026-01-01T00:00:00.000Z",
        localChecksums: { [SYNC_KEY]: REMOTE_CHK, [PYC_KEY]: "old-bytecode" },
        remoteChecksums: { [SYNC_KEY]: REMOTE_CHK, [PYC_KEY]: "old-bytecode" },
      }
    );
    expect(Object.keys(classified.byKey)).toEqual([SYNC_KEY]);
  });

  it("re-pull at the same remote version after keeping local skips the picker", async () => {
    const ctx = makeContext();
    await seedBaseline(ctx);
    fetchConfigsApiMock.mockReset().mockResolvedValue({
      manifestVersion: 0,
      manifestCiphertext: null,
      payload: remotePayload(REMOTE_CHK),
      updated_at: "2026-01-01T00:00:00.000Z",
    });
    showQuickPickMock.mockResolvedValue([]);
    writeWithoutFollowMock.mockClear();

    const { executePullAppConfigs } = await import("../src/app-configs.js");
    const vscodeMod = await import("vscode");
    expect(await executePullAppConfigs(ctx, { trigger: "manual" })).toBe("success");
    expect(showQuickPickMock).toHaveBeenCalledTimes(1);

    vi.mocked(vscodeMod.window.showInformationMessage).mockClear();
    expect(await executePullAppConfigs(ctx, { trigger: "manual" })).toBe("success");
    expect(showQuickPickMock).toHaveBeenCalledTimes(1);
    expect(vscodeMod.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining(`Kept your local ${SYNC_KEY}`),
      "Review"
    );
    const settingsWrites = writeWithoutFollowMock.mock.calls.filter((c) =>
      String(c[0]).endsWith("settings.json")
    );
    expect(settingsWrites).toHaveLength(0);
  });

  it("a mixed pull offers a file kept local at the same remote version unchecked", async () => {
    const KEYS_KEY = "cursor-user/keybindings.json";
    const KEYS_OLD_CHK = computeChecksum(Buffer.from("[]"));
    const KEYS_NEW_BODY = Buffer.from('[{"key":"newer"}]');
    const KEYS_NEW_CHK = computeChecksum(KEYS_NEW_BODY);
    const ctx = makeContext();
    await saveAppStorageBaseline(ctx, {
      schemaVersion: APP_STORAGE_BASELINE_SCHEMA_VERSION,
      accountKey: "acct-test",
      destination: "cursor-sync-storage",
      remoteUpdatedAt: "2026-01-01T00:00:00.000Z",
      localChecksums: { [SYNC_KEY]: EDITED_CHK, [KEYS_KEY]: KEYS_OLD_CHK },
      remoteChecksums: { [SYNC_KEY]: EDITED_CHK, [KEYS_KEY]: KEYS_OLD_CHK },
    });
    const payloadWithKeybindings = (keysChecksum: string, keysBody: Buffer) => {
      const base = remotePayload(REMOTE_CHK);
      return {
        ...base,
        manifest: {
          ...base.manifest,
          files: {
            ...base.manifest.files,
            [KEYS_KEY]: { checksum: keysChecksum, sizeBytes: keysBody.length },
          },
        },
        files: {
          ...base.files,
          [KEYS_KEY]: { content: keysBody.toString("base64"), encoding: "base64" },
        },
      };
    };
    fetchConfigsApiMock.mockReset().mockResolvedValue({
      manifestVersion: 0,
      manifestCiphertext: null,
      payload: payloadWithKeybindings(KEYS_OLD_CHK, Buffer.from("[]")),
      updated_at: "2026-01-02T00:00:00.000Z",
    });
    getEncryptedR2ObjectMock.mockImplementation(
      async (_creds: unknown, _dek: Buffer, _userId: string, _keyVersion: number, key: string) =>
        String(key).includes("keybindings") ? KEYS_NEW_BODY : REMOTE_BODY
    );
    scanLocalAppConfigFilesMock.mockResolvedValue({
      ...(await scanLocalAppConfigFilesMock()),
      checksums: { [SYNC_KEY]: EDITED_CHK, [KEYS_KEY]: KEYS_OLD_CHK },
    });
    diskStore.set("/tmp/cursor-user/keybindings.json", Buffer.from("[]"));
    showQuickPickMock.mockResolvedValue([]);

    const { executePullAppConfigs } = await import("../src/app-configs.js");
    expect(await executePullAppConfigs(ctx, { trigger: "manual" })).toBe("success");
    const firstItems = showQuickPickMock.mock.calls[0]?.[0] as Array<{ label: string; picked?: boolean }>;
    expect(firstItems).toEqual([{ label: SYNC_KEY, picked: true }]);

    fetchConfigsApiMock.mockResolvedValue({
      manifestVersion: 0,
      manifestCiphertext: null,
      payload: payloadWithKeybindings(KEYS_NEW_CHK, KEYS_NEW_BODY),
      updated_at: "2026-01-03T00:00:00.000Z",
    });
    showQuickPickMock.mockReset();
    showQuickPickMock.mockImplementation(async (items: Array<{ label: string; picked?: boolean }>) =>
      items.filter((item) => item.picked)
    );
    writeWithoutFollowMock.mockClear();

    expect(await executePullAppConfigs(ctx, { trigger: "manual" })).toBe("success");

    const items = showQuickPickMock.mock.calls[0]?.[0] as Array<{ label: string; picked?: boolean }>;
    expect(items.find((item) => item.label === SYNC_KEY)?.picked).toBe(false);
    expect(items.find((item) => item.label === KEYS_KEY)?.picked).toBe(true);
    const writtenPaths = writeWithoutFollowMock.mock.calls.map((c) => String(c[0]));
    expect(writtenPaths.some((p) => p.endsWith("settings.json"))).toBe(false);
    expect(writtenPaths.some((p) => p.endsWith("keybindings.json"))).toBe(true);
  });

  it("Review on the kept-local toast runs a key-filtered pull without clearing the decline", async () => {
    const ctx = makeContext();
    await seedBaseline(ctx);
    fetchConfigsApiMock.mockReset().mockResolvedValue({
      manifestVersion: 0,
      manifestCiphertext: null,
      payload: remotePayload(REMOTE_CHK),
      updated_at: "2026-01-01T00:00:00.000Z",
    });
    showQuickPickMock.mockResolvedValue([]);
    executePullMock.mockClear();

    const { executePullAppConfigs, determineAppStorageSyncAction } = await import("../src/app-configs.js");
    const vscodeMod = await import("vscode");
    expect(await executePullAppConfigs(ctx, { trigger: "manual" })).toBe("success");

    vi.mocked(vscodeMod.window.showInformationMessage).mockClear();
    vi.mocked(vscodeMod.window.showInformationMessage).mockResolvedValueOnce("Review" as never);
    expect(await executePullAppConfigs(ctx, { trigger: "manual" })).toBe("success");
    await vi.waitFor(() => expect(executePullMock).toHaveBeenCalledWith(ctx, { keys: [SYNC_KEY] }));

    showQuickPickMock.mockReset().mockResolvedValue(undefined);
    writeWithoutFollowMock.mockClear();
    await executePullAppConfigs(ctx, { trigger: "manual", keys: [SYNC_KEY] });
    expect(showQuickPickMock).toHaveBeenCalledTimes(1);
    expect(writeWithoutFollowMock).not.toHaveBeenCalled();

    const plan = await determineAppStorageSyncAction(ctx, { trigger: "syncNow" });
    expect(plan.action).toBe("conflict");
  });

  it("conflict toast offers Review Pull and Push Local; Push Local needs a modal confirmation", async () => {
    const ctx = makeContext();
    const app = await import("../src/app-configs.js");
    const vscodeMod = await import("vscode");
    executePullMock.mockClear();
    executePushMock.mockClear();

    vi.mocked(vscodeMod.window.showErrorMessage).mockReset().mockResolvedValueOnce("Review Pull" as never);
    await app.notifyAppStorageConflicts(ctx, [SYNC_KEY], { trigger: "syncNow" });
    expect(vscodeMod.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("Nothing was overwritten"),
      app.APP_STORAGE_CONFLICT_REVIEW_PULL,
      app.APP_STORAGE_CONFLICT_PUSH_LOCAL
    );
    await vi.waitFor(() => expect(executePullMock).toHaveBeenCalledWith(ctx, { keys: [SYNC_KEY] }));
    expect(executePushMock).not.toHaveBeenCalled();

    vi.mocked(vscodeMod.window.showWarningMessage).mockReset().mockResolvedValueOnce(undefined as never);
    await app.resolveAppStorageConflictChoice(ctx, [SYNC_KEY], app.APP_STORAGE_CONFLICT_PUSH_LOCAL);
    expect(vscodeMod.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining("The other device's version will be overwritten"),
      { modal: true },
      app.APP_STORAGE_CONFLICT_PUSH_LOCAL
    );
    expect(executePushMock).not.toHaveBeenCalled();

    vi.mocked(vscodeMod.window.showWarningMessage).mockResolvedValueOnce(
      app.APP_STORAGE_CONFLICT_PUSH_LOCAL as never
    );
    await app.resolveAppStorageConflictChoice(ctx, [SYNC_KEY], app.APP_STORAGE_CONFLICT_PUSH_LOCAL);
    expect(executePushMock).toHaveBeenCalledWith(ctx, { keys: [SYNC_KEY] });

    executePullMock.mockClear();
    executePushMock.mockClear();
    await app.resolveAppStorageConflictChoice(ctx, [SYNC_KEY], undefined);
    expect(executePullMock).not.toHaveBeenCalled();
    expect(executePushMock).not.toHaveBeenCalled();
  });

  it("scheduled conflict toast shows once per conflict set and again after a non-conflict result", async () => {
    const ctx = makeContext();
    await seedBaseline(ctx);
    const app = await import("../src/app-configs.js");
    const vscodeMod = await import("vscode");
    const warn = vi.mocked(vscodeMod.window.showWarningMessage).mockReset().mockResolvedValue(undefined as never);
    addSyncHistoryEntryMock.mockClear();

    await app.notifyAppStorageConflicts(ctx, [SYNC_KEY], { scheduled: true });
    await app.notifyAppStorageConflicts(ctx, [SYNC_KEY], { scheduled: true });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(addSyncHistoryEntryMock).toHaveBeenCalledTimes(1);

    fetchConfigsApiMock.mockReset().mockResolvedValue({
      manifestVersion: 0,
      manifestCiphertext: null,
      payload: remotePayload(REMOTE_CHK),
      updated_at: "2026-01-01T00:00:00.000Z",
    });
    const scan = await scanLocalAppConfigFilesMock();
    scanLocalAppConfigFilesMock.mockResolvedValue({ ...scan, checksums: { [SYNC_KEY]: REMOTE_CHK } });
    const plan = await app.determineAppStorageSyncAction(ctx, { trigger: "scheduled" });
    expect(plan.action).toBe("none");

    await app.notifyAppStorageConflicts(ctx, [SYNC_KEY], { scheduled: true });
    expect(warn).toHaveBeenCalledTimes(2);
  });

  describe("encrypted storage: decline the only pull candidate around logout and login", () => {
    async function setupEncryptedRemote(ctx: vscode.ExtensionContext): Promise<void> {
      await import("../src/app-configs.js");
      const actualConfigsSync = await vi.importActual<typeof import("../src/e2e/configs-sync.js")>(
        "../src/e2e/configs-sync.js"
      );
      decryptManifestPayloadMock.mockImplementation(actualConfigsSync.decryptManifestPayload);
      const manifestCiphertext = actualConfigsSync.encryptManifestPayload(
        Buffer.alloc(32, 2),
        "user-1",
        1,
        remotePayload(REMOTE_CHK) as import("../src/e2e/manifest-payload.js").E2eConfigsManifestPayload
      );
      const encryptedResponse = {
        manifestVersion: 2,
        manifestCiphertext,
        payload: null,
        updated_at: "2026-01-02T00:00:00.000Z",
      };
      fetchConfigsApiMock.mockReset().mockResolvedValue(encryptedResponse);
      const { mockFetchJsonResponse } = await import("./mock-fetch-json.js");
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(mockFetchJsonResponse(encryptedResponse)));
      await saveAppStorageBaseline(ctx, {
        schemaVersion: APP_STORAGE_BASELINE_SCHEMA_VERSION,
        accountKey: "acct-test",
        destination: "cursor-sync-storage",
        remoteUpdatedAt: "2026-01-01T00:00:00.000Z",
        localChecksums: { [SYNC_KEY]: EDITED_CHK },
        remoteChecksums: { [SYNC_KEY]: EDITED_CHK },
      });
    }

    async function logoutThenLogin(ctx: vscode.ExtensionContext, session: string): Promise<void> {
      const { clearAppSessionArtifactsForLogout } = await import("../src/app-session-state.js");
      expect(await clearAppSessionArtifactsForLogout(ctx)).toBe(true);
      const { loadSyncDeclineStore } = await import("../src/app-storage-sync-declines.js");
      expect(await loadSyncDeclineStore(ctx)).toEqual({});
      getAppSessionMock.mockResolvedValue(session);
    }

    it("pull ends up to date, Sync Now after logout and login uploads nothing", async () => {
      const ctx = makeContext();
      await setupEncryptedRemote(ctx);
      await logoutThenLogin(ctx, "jwt");

      showQuickPickMock.mockImplementation(async (items: { label: string; picked?: boolean }[]) => {
        expect(items.map((i) => [i.label, i.picked])).toEqual([[SYNC_KEY, true]]);
        return [];
      });
      const vscodeMod = await import("vscode");
      const { executePullAppConfigs, determineAppStorageSyncAction } = await import(
        "../src/app-configs.js"
      );
      expect(await executePullAppConfigs(ctx, { trigger: "manual" })).toBe("success");
      expect(vscodeMod.window.showInformationMessage).toHaveBeenCalledWith(
        expect.stringContaining("up to date")
      );
      expect(writeWithoutFollowMock).not.toHaveBeenCalled();

      await logoutThenLogin(ctx, "jwt");

      const plan = await determineAppStorageSyncAction(ctx, { trigger: "syncNow" });
      expect(plan).toEqual({ action: "none" });
      expect(putEncryptedR2ObjectMock).not.toHaveBeenCalled();
      expect(putConfigsManifestWithRetryMock).not.toHaveBeenCalled();
    });

    it("a decline recorded by one user is not visible to another user on the same machine", async () => {
      const ctx = makeContext();
      await setupEncryptedRemote(ctx);
      showQuickPickMock.mockResolvedValue([]);
      const { executePullAppConfigs } = await import("../src/app-configs.js");
      expect(await executePullAppConfigs(ctx, { trigger: "manual" })).toBe("success");

      const { loadSyncDeclineStore } = await import("../src/app-storage-sync-declines.js");
      expect((await loadSyncDeclineStore(ctx))[SYNC_KEY]?.pullOverwriteRemoteChecksum).toBe(
        REMOTE_CHK
      );

      await logoutThenLogin(ctx, "jwt-user-2");
      expect(await loadSyncDeclineStore(ctx)).toEqual({});

      await logoutThenLogin(ctx, "jwt");
      expect((await loadSyncDeclineStore(ctx))[SYNC_KEY]?.pullOverwriteRemoteChecksum).toBe(
        REMOTE_CHK
      );
    });

    it("legacy declines move to the signed-in account only when it owns the only baseline", async () => {
      const ctx = makeContext();
      await setupEncryptedRemote(ctx);
      await ctx.globalState.update("appStorage.syncDeclines.v2", {
        [SYNC_KEY]: { pullOverwriteRemoteChecksum: REMOTE_CHK },
      });
      const { loadSyncDeclineStore } = await import("../src/app-storage-sync-declines.js");

      getAppSessionMock.mockResolvedValue("jwt-user-2");
      expect(await loadSyncDeclineStore(ctx)).toEqual({});
      expect(ctx.globalState.get("appStorage.syncDeclines.v2")).toBeUndefined();
      getAppSessionMock.mockResolvedValue("jwt");
      expect(await loadSyncDeclineStore(ctx)).toEqual({});

      const ctx2 = makeContext();
      await setupEncryptedRemote(ctx2);
      await ctx2.globalState.update("appStorage.syncDeclines.v2", {
        [SYNC_KEY]: { pullOverwriteRemoteChecksum: REMOTE_CHK },
      });
      expect(await loadSyncDeclineStore(ctx2)).toEqual({
        [SYNC_KEY]: { pullOverwriteRemoteChecksum: REMOTE_CHK },
      });
    });

    it("a locked encrypted remote blocks Sync Now instead of planning a push of every file", async () => {
      const ctx = makeContext();
      await setupEncryptedRemote(ctx);
      const gate = await import("../src/e2e/gate.js");
      vi.mocked(gate.requireE2eUnlocked).mockResolvedValueOnce({
        ok: false,
        kind: "locked",
        message: "Unlock sync encryption first.",
      } as Awaited<ReturnType<typeof gate.requireE2eUnlocked>>);
      const { determineAppStorageSyncAction } = await import("../src/app-configs.js");
      const plan = await determineAppStorageSyncAction(ctx, { trigger: "syncNow" });
      expect(plan.action).toBe("blocked");
    });
  });

  describe("extension list on Cursor Sync storage pull", () => {
    const EXT_KEY = "cursor-user/extensions.json";
    const EXT_BODY = Buffer.from(
      JSON.stringify([
        { id: "EditorConfig.EditorConfig", version: "0.16.4" },
        { id: "mechatroner.rainbow-csv", version: "3.12.0" },
      ])
    );

    function payloadWithExtensions() {
      const base = remotePayload(REMOTE_CHK);
      return {
        ...base,
        manifest: {
          ...base.manifest,
          files: {
            ...base.manifest.files,
            [EXT_KEY]: { checksum: computeChecksum(EXT_BODY), sizeBytes: EXT_BODY.length },
          },
        },
        files: {
          ...base.files,
          [EXT_KEY]: { content: EXT_BODY.toString("base64"), encoding: "base64" },
        },
      };
    }

    beforeEach(() => {
      fetchConfigsApiMock.mockReset().mockResolvedValue({
        manifestVersion: 0,
        manifestCiphertext: null,
        payload: payloadWithExtensions(),
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      getEncryptedR2ObjectMock.mockImplementation(
        async (_c: unknown, _d: unknown, _u: unknown, _v: unknown, syncKey: string) =>
          syncKey === EXT_KEY ? EXT_BODY : REMOTE_BODY
      );
      showQuickPickMock.mockResolvedValue([]);
    });

    it("manual pull applies the remote extension list", async () => {
      const ctx = makeContext();
      await seedBaseline(ctx);
      const { executePullAppConfigs } = await import("../src/app-configs.js");
      expect(await executePullAppConfigs(ctx, { trigger: "manual" })).toBe("success");
      expect(applySyncedExtensionListMock).toHaveBeenCalledTimes(1);
      expect(applySyncedExtensionListMock.mock.calls[0]?.[0]).toBe(EXT_BODY.toString("utf-8"));
    });

    it("manual pull finishes only after the extension list is applied, so a following push sees it", async () => {
      const ctx = makeContext();
      await seedBaseline(ctx);
      let finishApply: () => void = () => undefined;
      applySyncedExtensionListMock.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finishApply = resolve;
          })
      );
      const { executePullAppConfigs } = await import("../src/app-configs.js");
      let settled = false;
      const pull = executePullAppConfigs(ctx, { trigger: "manual" }).then((result) => {
        settled = true;
        return result;
      });

      await vi.waitFor(() => expect(applySyncedExtensionListMock).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(settled).toBe(false);

      finishApply();
      expect(await pull).toBe("success");
    });

    it("scheduled pull does not apply the remote extension list", async () => {
      const ctx = makeContext();
      await seedBaseline(ctx);
      const { executePullAppConfigs } = await import("../src/app-configs.js");
      await executePullAppConfigs(ctx, { trigger: "scheduled" });
      expect(applySyncedExtensionListMock).not.toHaveBeenCalled();
    });
  });
});
