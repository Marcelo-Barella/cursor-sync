import * as path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";
import type { SyncState } from "../src/types.js";

const GIST_ID = "abcdef1234567890abcdef1234567890";
const ROOTS = { cursorUser: "/tmp/gist-kept/User", dotCursor: "/tmp/gist-kept/.cursor" };
const SETTINGS_KEY = "cursor-user/settings.json";
const KEYBINDINGS_KEY = "cursor-user/keybindings.json";
const SETTINGS_PATH = path.join(ROOTS.cursorUser, "settings.json");
const KEYBINDINGS_PATH = path.join(ROOTS.cursorUser, "keybindings.json");

const disk = vi.hoisted(() => new Map<string, Buffer>());
const stateRef = vi.hoisted(() => ({ value: undefined as SyncState | undefined }));
const remoteRef = vi.hoisted(() => ({ files: {} as Record<string, string> }));
const showQuickPickMock = vi.hoisted(() => vi.fn());
const showSyncFailureWithDebugMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock("vscode", async () => {
  const actual = await import("./__mocks__/vscode.js");
  return {
    ...actual,
    workspace: {
      ...actual.workspace,
      getConfiguration: () => ({
        get: <T>(key: string, defaultValue?: T) => {
          if (key === "safeMode") return true as T;
          if (key === "syncProfileName") return "default" as T;
          return defaultValue;
        },
        has: () => true,
        inspect: () => undefined,
        update: async () => {},
      }),
    },
    window: {
      ...actual.window,
      showQuickPick: showQuickPickMock,
      showInformationMessage: vi.fn(),
      showWarningMessage: vi.fn(),
      showErrorMessage: vi.fn(),
    },
  };
});

vi.mock("node:fs/promises", () => ({
  readFile: vi.fn(async (p: string) => {
    const hit = disk.get(String(p));
    if (!hit) {
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    }
    return hit;
  }),
  writeFile: vi.fn(async (p: string, data: Buffer | string) => {
    disk.set(String(p), Buffer.isBuffer(data) ? data : Buffer.from(data));
  }),
  rename: vi.fn(async (from: string, to: string) => {
    const data = disk.get(String(from));
    if (data) {
      disk.set(String(to), data);
      disk.delete(String(from));
    }
  }),
  mkdir: vi.fn().mockResolvedValue(undefined),
  stat: vi.fn().mockResolvedValue({ isDirectory: () => true, isFile: () => true, size: 10 }),
  readdir: vi.fn().mockResolvedValue([]),
  unlink: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../src/diagnostics.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/diagnostics.js")>();
  return {
    ...actual,
    getLogger: () => ({ appendLine: vi.fn() }),
    loadSyncState: vi.fn(async () => stateRef.value),
    saveSyncState: vi.fn(async (_ctx: unknown, state: SyncState) => {
      stateRef.value = JSON.parse(JSON.stringify(state)) as SyncState;
    }),
    addSyncHistoryEntry: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock("../src/gist.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/gist.js")>();
  class FakeGistClient {
    async getGist(id: string) {
      return {
        ok: true,
        data: { id, html_url: "", description: "", files: gistFiles(), created_at: "", updated_at: "" },
      };
    }
    async findExistingGist() {
      return { ok: true, data: { id: GIST_ID } };
    }
  }
  return { ...actual, GistClient: FakeGistClient };
});

vi.mock("../src/auth.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/auth.js")>();
  return { ...actual, requireToken: async () => "token", getToken: async () => "token" };
});

vi.mock("../src/app-auth.js", () => ({ getAppSession: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../src/e2e/gate.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/e2e/gate.js")>();
  return {
    ...actual,
    requireE2eUnlocked: vi.fn().mockResolvedValue({ ok: true, kind: "gist_plaintext" }),
  };
});
vi.mock("../src/sync-debug.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/sync-debug.js")>();
  return { ...actual, showSyncFailureWithDebug: showSyncFailureWithDebugMock };
});
vi.mock("../src/analytics.js", () => ({ sendEvent: vi.fn() }));
vi.mock("../src/extensions.js", () => ({
  applySyncedExtensionList: vi.fn().mockResolvedValue(undefined),
  generateExtensionsJson: () => "[]",
  writeExtensionsFile: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../src/rollback.js", () => ({
  createBackup: async () => ({ entries: [], failedPaths: [] }),
  rollbackFromBackup: async () => {},
  pruneOldBackups: async () => {},
}));
vi.mock("../src/paths.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/paths.js")>();
  return {
    ...actual,
    resolveSyncRoots: () => ROOTS,
    enumerateSyncFiles: async () => [
      { absolutePath: SETTINGS_PATH, relativeSyncKey: SETTINGS_KEY },
      { absolutePath: KEYBINDINGS_PATH, relativeSyncKey: KEYBINDINGS_KEY },
    ],
  };
});

import { computeChecksum } from "../src/packaging.js";
import { syncKeyToGistFileName } from "../src/paths.js";

function gistFiles(): Record<string, { content: string }> {
  const files: Record<string, { checksum: string; sizeBytes: number }> = {};
  const out: Record<string, { content: string }> = {};
  for (const [key, body] of Object.entries(remoteRef.files)) {
    files[key] = { checksum: computeChecksum(Buffer.from(body)), sizeBytes: body.length };
    out[syncKeyToGistFileName(key)] = { content: body };
  }
  out["manifest.json"] = {
    content: JSON.stringify({
      schemaVersion: 1,
      syncProfileName: "default",
      createdAt: "2026-01-01T00:00:00.000Z",
      sourceMachineId: "machine-a",
      sourceOS: "linux",
      files,
    }),
  };
  return out;
}

const sum = (body: string) => computeChecksum(Buffer.from(body));

const LOCAL_B = '{"machine":"B"}';
const REMOTE_A = '{"machine":"A"}';
const REMOTE_A2 = '{"machine":"A","v":2}';
const KEYS_OLD = '[{"key":"old"}]';
const KEYS_NEW = '[{"key":"new"}]';

function makeContext(): vscode.ExtensionContext {
  return {
    globalStorageUri: { fsPath: "/tmp/gist-kept/storage" },
    globalState: { get: () => undefined, update: async () => {}, keys: () => [] },
    secrets: { get: async () => "token", store: async () => {}, delete: async () => {} },
    subscriptions: [],
  } as unknown as vscode.ExtensionContext;
}

function seed(options: { baselineSettings?: string; remoteSettings: string }): void {
  disk.clear();
  disk.set(SETTINGS_PATH, Buffer.from(LOCAL_B));
  disk.set(KEYBINDINGS_PATH, Buffer.from(KEYS_OLD));
  remoteRef.files = { [SETTINGS_KEY]: options.remoteSettings, [KEYBINDINGS_KEY]: KEYS_NEW };
  const baseline: Record<string, string> = { [KEYBINDINGS_KEY]: sum(KEYS_OLD) };
  if (options.baselineSettings !== undefined) {
    baseline[SETTINGS_KEY] = sum(options.baselineSettings);
  }
  stateRef.value = {
    lastSyncTimestamp: "2026-01-01T00:00:00.000Z",
    lastSyncDirection: "push",
    gistId: GIST_ID,
    localChecksums: { ...baseline },
    remoteChecksums: { ...baseline },
  };
}

function pickOnly(keys: string[]) {
  showQuickPickMock.mockImplementation(async (items: Array<{ label: string }>) =>
    items.filter((i) => keys.includes(i.label))
  );
}

async function manualPull() {
  const { executePull } = await import("../src/pull.js");
  return executePull(makeContext(), { trigger: "manual", skipOperationLock: true });
}

async function syncDecision() {
  const { determineSyncAction } = await import("../src/scheduler.js");
  return determineSyncAction(makeContext(), { allowAuthPrompt: false });
}

describe("Gist pull: a kept-local file never becomes remote truth or gets silently overwritten", () => {
  beforeEach(async () => {
    vi.resetModules();
    showQuickPickMock.mockReset();
    showSyncFailureWithDebugMock.mockClear();
  });

  it("first pull: unchecking a local-only settings.json makes Sync Now a conflict instead of pushing it over the remote", async () => {
    seed({ remoteSettings: REMOTE_A });
    pickOnly([KEYBINDINGS_KEY]);

    expect(await manualPull()).toEqual({ status: "success" });
    expect(disk.get(SETTINGS_PATH)?.toString()).toBe(LOCAL_B);
    expect(disk.get(KEYBINDINGS_PATH)?.toString()).toBe(KEYS_NEW);
    expect(stateRef.value?.keptLocalRemoteChecksums).toEqual({ [SETTINGS_KEY]: sum(REMOTE_A) });

    expect(await syncDecision()).toEqual({ action: "conflict", keys: [SETTINGS_KEY] });
    const { getPendingConflicts } = await import("../src/conflicts.js");
    expect(getPendingConflicts().map((c) => c.relativeSyncKey)).toEqual([SETTINGS_KEY]);
  });

  it("editing a kept-local file before the next pull is a conflict, not a push", async () => {
    seed({ baselineSettings: LOCAL_B, remoteSettings: REMOTE_A });
    pickOnly([KEYBINDINGS_KEY]);
    await manualPull();
    expect(stateRef.value?.keptLocalRemoteChecksums).toEqual({ [SETTINGS_KEY]: sum(REMOTE_A) });
    expect(await syncDecision()).toEqual({ action: "none" });

    disk.set(SETTINGS_PATH, Buffer.from('{"machine":"B","edited":true}'));
    expect(await syncDecision()).toEqual({ action: "conflict", keys: [SETTINGS_KEY] });
  });

  it("unchecking every file leaves them alone instead of a picker-less Sync Now pull", async () => {
    seed({ baselineSettings: LOCAL_B, remoteSettings: REMOTE_A });
    pickOnly([]);

    expect(await manualPull()).toEqual({ status: "success" });
    expect(stateRef.value?.keptLocalRemoteChecksums).toEqual({
      [SETTINGS_KEY]: sum(REMOTE_A),
      [KEYBINDINGS_KEY]: sum(KEYS_NEW),
    });
    expect(await syncDecision()).toEqual({ action: "none" });
    expect(disk.get(SETTINGS_PATH)?.toString()).toBe(LOCAL_B);
    expect(disk.get(KEYBINDINGS_PATH)?.toString()).toBe(KEYS_OLD);
  });

  it("dismissing the picker keeps local for every changed remote file", async () => {
    seed({ baselineSettings: LOCAL_B, remoteSettings: REMOTE_A });
    showQuickPickMock.mockResolvedValue(undefined);

    expect(await manualPull()).toEqual({ status: "failure" });
    expect(stateRef.value?.keptLocalRemoteChecksums).toEqual({
      [SETTINGS_KEY]: sum(REMOTE_A),
      [KEYBINDINGS_KEY]: sum(KEYS_NEW),
    });
    expect(await syncDecision()).toEqual({ action: "none" });
  });

  it("unchecking a file whose remote did not change still lets a local edit push", async () => {
    seed({ baselineSettings: REMOTE_A, remoteSettings: REMOTE_A });
    pickOnly([KEYBINDINGS_KEY]);

    expect(await manualPull()).toEqual({ status: "success" });
    expect(stateRef.value?.keptLocalRemoteChecksums).toBeUndefined();
    expect(await syncDecision()).toEqual({ action: "push" });
  });

  it("taking the remote file on a later pull clears the kept-local record", async () => {
    seed({ remoteSettings: REMOTE_A });
    pickOnly([KEYBINDINGS_KEY]);
    await manualPull();

    pickOnly([SETTINGS_KEY, KEYBINDINGS_KEY]);
    expect(await manualPull()).toEqual({ status: "success" });
    expect(disk.get(SETTINGS_PATH)?.toString()).toBe(REMOTE_A);
    expect(stateRef.value?.keptLocalRemoteChecksums).toBeUndefined();
    expect(await syncDecision()).toEqual({ action: "none" });
  });

  it("a newer remote version falls back to the normal conflict rules", async () => {
    seed({ remoteSettings: REMOTE_A });
    pickOnly([KEYBINDINGS_KEY]);
    await manualPull();

    remoteRef.files[SETTINGS_KEY] = REMOTE_A2;
    expect(await syncDecision()).toEqual({ action: "conflict", keys: [SETTINGS_KEY] });

    disk.set(SETTINGS_PATH, Buffer.from(REMOTE_A2));
    expect((await syncDecision()).action).not.toBe("conflict");
  });
});

describe("Gist pull: kept-local files survive mixed and picker-less pulls", () => {
  const KEYS_NEWER = '[{"key":"newer"}]';

  beforeEach(() => {
    vi.resetModules();
    showQuickPickMock.mockReset();
  });

  async function keepSettingsWhileTakingKeybindings(): Promise<void> {
    seed({ baselineSettings: LOCAL_B, remoteSettings: REMOTE_A });
    pickOnly([KEYBINDINGS_KEY]);
    expect(await manualPull()).toEqual({ status: "success" });
    expect(stateRef.value?.remoteChecksums[SETTINGS_KEY]).toBe(sum(REMOTE_A));
    remoteRef.files[KEYBINDINGS_KEY] = KEYS_NEWER;
    showQuickPickMock.mockReset();
  }

  it("a scheduled pull for another file leaves the kept-local file alone", async () => {
    await keepSettingsWhileTakingKeybindings();
    const { executePull } = await import("../src/pull.js");

    expect(
      await executePull(makeContext(), { trigger: "scheduled", skipOperationLock: true })
    ).toEqual({ status: "success" });

    expect(showQuickPickMock).not.toHaveBeenCalled();
    expect(disk.get(SETTINGS_PATH)?.toString()).toBe(LOCAL_B);
    expect(disk.get(KEYBINDINGS_PATH)?.toString()).toBe(KEYS_NEWER);
    expect(stateRef.value?.keptLocalRemoteChecksums).toEqual({ [SETTINGS_KEY]: sum(REMOTE_A) });
    expect(await syncDecision()).toEqual({ action: "none" });
  });

  it("a mixed manual pull offers the kept-local file unchecked", async () => {
    await keepSettingsWhileTakingKeybindings();
    showQuickPickMock.mockImplementation(async (items: Array<{ label: string; picked?: boolean }>) =>
      items.filter((item) => item.picked)
    );

    expect(await manualPull()).toEqual({ status: "success" });

    const items = showQuickPickMock.mock.calls[0]?.[0] as Array<{ label: string; picked?: boolean }>;
    expect(items.find((item) => item.label === SETTINGS_KEY)?.picked).toBe(false);
    expect(items.find((item) => item.label === KEYBINDINGS_KEY)?.picked).toBe(true);
    expect(disk.get(SETTINGS_PATH)?.toString()).toBe(LOCAL_B);
    expect(disk.get(KEYBINDINGS_PATH)?.toString()).toBe(KEYS_NEWER);
  });

  it("Sync Now reports a kept-local file as a conflict instead of pushing it with another local edit", async () => {
    seed({ baselineSettings: LOCAL_B, remoteSettings: REMOTE_A });
    pickOnly([KEYBINDINGS_KEY]);
    expect(await manualPull()).toEqual({ status: "success" });
    disk.set(KEYBINDINGS_PATH, Buffer.from('[{"key":"local edit"}]'));

    expect(await syncDecision()).toEqual({ action: "conflict", keys: [SETTINGS_KEY] });
    const { getPendingConflicts } = await import("../src/conflicts.js");
    expect(getPendingConflicts().map((c) => c.relativeSyncKey)).toEqual([SETTINGS_KEY]);
  });

  it("a pull keeps the pending conflict for a file that stays kept local", async () => {
    await keepSettingsWhileTakingKeybindings();
    disk.set(SETTINGS_PATH, Buffer.from('{"machine":"B","edited":true}'));
    expect(await syncDecision()).toEqual({ action: "conflict", keys: [SETTINGS_KEY] });

    pickOnly([KEYBINDINGS_KEY]);
    expect(await manualPull()).toEqual({ status: "success" });

    expect(stateRef.value?.keptLocalRemoteChecksums).toEqual({ [SETTINGS_KEY]: sum(REMOTE_A) });
    const { getPendingConflicts } = await import("../src/conflicts.js");
    expect(getPendingConflicts().map((c) => c.relativeSyncKey)).toEqual([SETTINGS_KEY]);
  });

  it("a pull blocked by another conflict keeps the pending kept-local conflict", async () => {
    await keepSettingsWhileTakingKeybindings();
    disk.set(SETTINGS_PATH, Buffer.from('{"machine":"B","edited":true}'));
    expect(await syncDecision()).toEqual({ action: "conflict", keys: [SETTINGS_KEY] });

    disk.set(KEYBINDINGS_PATH, Buffer.from('[{"key":"local edit"}]'));
    expect(await manualPull()).toEqual({ status: "failure" });

    const { getPendingConflicts } = await import("../src/conflicts.js");
    expect(getPendingConflicts().map((c) => c.relativeSyncKey).sort()).toEqual(
      [KEYBINDINGS_KEY, SETTINGS_KEY].sort()
    );
  });

  it("Keep Local from Resolve Conflicts is honored when detectConflicts sees no conflict", async () => {
    await keepSettingsWhileTakingKeybindings();
    const edited = '{"machine":"B","edited":true}';
    disk.set(SETTINGS_PATH, Buffer.from(edited));
    expect(await syncDecision()).toEqual({ action: "conflict", keys: [SETTINGS_KEY] });

    showQuickPickMock.mockImplementation(
      async (items: Array<{ label: string }>, options?: { title?: string }) =>
        options?.title?.startsWith("Conflict:")
          ? items.find((item) => item.label === "Keep Local")
          : items
    );
    const { resolveConflictsCommand } = await import("../src/conflicts.js");
    await resolveConflictsCommand(makeContext());

    expect(await manualPull()).toEqual({ status: "success" });

    const overwriteItems = showQuickPickMock.mock.calls
      .filter((call) => (call[1] as { title?: string } | undefined)?.title === "Files to overwrite")
      .flatMap((call) => (call[0] as Array<{ label: string }>).map((item) => item.label));
    expect(overwriteItems).not.toContain(SETTINGS_KEY);
    expect(disk.get(SETTINGS_PATH)?.toString()).toBe(edited);
    expect(await syncDecision()).toEqual({ action: "push" });
  });
});

describe("F7: Gist ignores generated Python bytecode from older pushes", () => {
  const PYC_KEY =
    "dot-cursor/skills/transport-chat/scripts/__pycache__/cursor_chat_io.cpython-313.pyc";
  const PYC_PATH = path.join(
    ROOTS.dotCursor,
    "skills",
    "transport-chat",
    "scripts",
    "__pycache__",
    "cursor_chat_io.cpython-313.pyc"
  );

  beforeEach(() => {
    vi.resetModules();
    showQuickPickMock.mockReset();
  });

  function addRemoteBytecode(): void {
    remoteRef.files[PYC_KEY] = "bytecode-from-machine-a";
    const state = stateRef.value as SyncState;
    state.localChecksums[PYC_KEY] = sum("bytecode-old");
    state.remoteChecksums[PYC_KEY] = sum("bytecode-old");
  }

  it("never lists remote .pyc files in the pull picker, uses the shared placeholder, and does not write them", async () => {
    seed({ baselineSettings: LOCAL_B, remoteSettings: REMOTE_A });
    addRemoteBytecode();
    showQuickPickMock.mockImplementation(async (items: unknown[]) => items);

    expect(await manualPull()).toEqual({ status: "success" });

    const overwriteCall = showQuickPickMock.mock.calls.find(
      (call) => (call[1] as { title?: string } | undefined)?.title === "Files to overwrite"
    );
    expect(overwriteCall).toBeDefined();
    const labels = (overwriteCall?.[0] as Array<{ label: string }>).map((item) => item.label);
    expect(labels).toContain(SETTINGS_KEY);
    expect(labels).not.toContain(PYC_KEY);
    const { PULL_OVERWRITE_PICKER_PLACEHOLDER } = await import(
      "../src/sync-generated-artifacts.js"
    );
    expect((overwriteCall?.[1] as { placeHolder?: string }).placeHolder).toBe(
      PULL_OVERWRITE_PICKER_PLACEHOLDER
    );
    expect(disk.has(PYC_PATH)).toBe(false);
  });

  it("Sync Now does nothing when only remote or baseline bytecode differs", async () => {
    seed({ baselineSettings: REMOTE_A, remoteSettings: REMOTE_A });
    disk.set(SETTINGS_PATH, Buffer.from(REMOTE_A));
    remoteRef.files[KEYBINDINGS_KEY] = KEYS_OLD;
    addRemoteBytecode();

    expect(await syncDecision()).toEqual({ action: "none" });
  });
});

describe("nextKeptLocalRemoteChecksums", () => {
  it("records kept keys at the current remote checksum, drops settled and superseded entries", async () => {
    const { nextKeptLocalRemoteChecksums } = await import("../src/pull.js");
    expect(
      nextKeptLocalRemoteChecksums(
        { a: "r1", b: "r1", c: "old" },
        { a: "r1", b: "r1", c: "new", d: "r4" },
        ["d"],
        ["b"]
      )
    ).toEqual({ a: "r1", d: "r4" });
    expect(nextKeptLocalRemoteChecksums(undefined, { a: "r1" }, [], [])).toBeUndefined();
    expect(nextKeptLocalRemoteChecksums(undefined, {}, ["gone"], [])).toBeUndefined();
  });
});

describe("Gist scheduled conflict toast", () => {
  it("shows once per conflict set and again after the conflict clears", async () => {
    vi.resetModules();
    showSyncFailureWithDebugMock.mockClear();
    const scheduler = await import("../src/scheduler.js");
    const decide = vi.spyOn(scheduler.scheduledSyncActionResolver, "determineSyncAction");
    const ctx = makeContext();

    decide.mockResolvedValue({ action: "conflict", keys: [SETTINGS_KEY] });
    await scheduler.scheduledTick(ctx);
    await scheduler.scheduledTick(ctx);
    expect(showSyncFailureWithDebugMock).toHaveBeenCalledTimes(1);

    decide.mockResolvedValue({ action: "none" });
    await scheduler.scheduledTick(ctx);
    decide.mockResolvedValue({ action: "conflict", keys: [SETTINGS_KEY] });
    await scheduler.scheduledTick(ctx);
    expect(showSyncFailureWithDebugMock).toHaveBeenCalledTimes(2);
  });
});
