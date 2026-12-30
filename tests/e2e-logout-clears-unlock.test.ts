import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as os from "node:os";
import * as path from "node:path";
import { APP_SESSION_SECRET } from "../src/app-auth.js";

const showWarningMessageMock = vi.hoisted(() => vi.fn());
const showInformationMessageMock = vi.hoisted(() => vi.fn());
const showErrorMessageMock = vi.hoisted(() => vi.fn());
const showQuickPickMock = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));
const fetchMock = vi.hoisted(() => vi.fn());

vi.mock("../src/sidebar/index.js", () => ({
  refreshSidebar: vi.fn(),
}));

vi.mock("../src/sync-context.js", () => ({
  refreshSyncCommandContexts: vi.fn(),
  refreshSyncCommandContextsAndStatusBar: vi.fn(),
}));

vi.mock("../src/app-r2-storage.js", () => ({
  clearR2CredentialsCache: vi.fn(),
}));

vi.mock("../src/sync-status-bar.js", () => ({
  refreshSyncStatusBar: vi.fn(async () => undefined),
}));

vi.mock("../src/diagnostics.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/diagnostics.js")>();
  return {
    ...actual,
    getLogger: () => ({ appendLine: vi.fn(), show: vi.fn() }),
  };
});

vi.mock("../src/e2e/keys-client.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/e2e/keys-client.js")>();
  return {
    ...actual,
    fetchServerKeyMaterial: vi.fn(async () => ({
      fetchedFromNetwork: false,
      cache: {
        presence: "set",
        verification: "verified",
        keyMaterial: {
          keyVersion: 1,
          kdf: "argon2id",
          kdfParams: { m: 64 * 1024 * 1024, t: 3, p: 1 },
          salt: Buffer.alloc(16),
          passWrap: { nonce: Buffer.alloc(12), ct: Buffer.alloc(32) },
          recoveryWrap: { nonce: Buffer.alloc(12), ct: Buffer.alloc(32) },
        },
      },
    })),
  };
});

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({
      get: <T>(_key: string, defaultValue?: T) => defaultValue,
      inspect: () => undefined,
      update: vi.fn(),
    }),
  },
  window: {
    showWarningMessage: (...args: unknown[]) => showWarningMessageMock(...args),
    showInformationMessage: (...args: unknown[]) => showInformationMessageMock(...args),
    showErrorMessage: (...args: unknown[]) => showErrorMessageMock(...args),
    showQuickPick: (...args: unknown[]) => showQuickPickMock(...args),
    withProgress: vi.fn(
      async (
        _options: unknown,
        task: (progress: { report: (v: { message?: string }) => void }) => Promise<void>
      ) => task({ report: vi.fn() })
    ),
    createOutputChannel: () => ({ appendLine: vi.fn(), show: vi.fn() }),
  },
  commands: {
    executeCommand: vi.fn(async () => undefined),
  },
  ProgressLocation: { Notification: 15 },
  ConfigurationTarget: { Global: 1 },
}));

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

function makeContext() {
  const secretsStore = new Map<string, string>();
  const state: Record<string, unknown> = {};
  return {
    secrets: {
      get: async (key: string) => secretsStore.get(key),
      store: async (key: string, value: string) => {
        secretsStore.set(key, value);
      },
      delete: async (key: string) => {
        secretsStore.delete(key);
      },
    },
    globalState: {
      get: <T>(key: string) => state[key] as T,
      update: async (key: string, value: unknown) => {
        if (value === undefined) {
          delete state[key];
        } else {
          state[key] = value;
        }
      },
    },
    globalStorageUri: {
      fsPath: path.join(os.tmpdir(), `cursor-sync-logout-unlock-${Date.now()}-${Math.random()}`),
    },
    _secretsStore: secretsStore,
    _state: state,
  };
}

describe("F6: logout clears encrypted sync unlock state", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ status: 404 });
    showWarningMessageMock.mockReset();
    showInformationMessageMock.mockReset();
    showErrorMessageMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("requires unlocking again after logout and login", async () => {
    const token = makeJwt({ sub: "user-1", email: "user@example.com", email_verified: true });
    const ctx = makeContext();
    const { setAppSession, executeLogoutAppSession } = await import("../src/app-auth.js");
    const { storeDek, rememberDekVersion, dekSecretKey } = await import(
      "../src/e2e/dek-storage.js"
    );
    const gate = await import("../src/e2e/gate.js");

    await setAppSession(ctx as never, token);
    await storeDek(ctx as never, "user-1", 1, Buffer.alloc(32, 7));
    await rememberDekVersion(ctx as never, "user-1", 1);
    expect((await gate.refreshE2eGateContext(ctx as never, { bypassCache: true })).phase).toBe(
      "unlocked"
    );

    showWarningMessageMock.mockResolvedValue("Log out");
    await executeLogoutAppSession(ctx as never);
    expect(showInformationMessageMock).toHaveBeenCalledWith("Logged out of Cursor Sync storage.");

    expect(ctx._secretsStore.has(dekSecretKey("user-1", 1))).toBe(false);
    expect(ctx._state["cursorSync.e2e.lastUserId"]).toBe("user-1");
    expect(ctx._state["cursorSync.e2e.dekVersions"]).toBeUndefined();
    expect(await gate.gistPlaintextAllowedWithoutAppSession(ctx as never)).toBe(false);
    expect((await gate.requireE2eUnlocked(ctx as never, { gistSync: true })).ok).toBe(false);

    await setAppSession(ctx as never, token);
    const afterLogin = await gate.resolveE2eGateSnapshot(ctx as never);
    expect(afterLogin.phase).toBe("locked");

    const { runUnlockFlow } = await import("../src/e2e/commands.js");
    showInformationMessageMock.mockReset();
    expect(await runUnlockFlow(ctx as never)).toBe(false);
    expect(showQuickPickMock).toHaveBeenCalled();
    expect(showInformationMessageMock).not.toHaveBeenCalledWith("Sync is not locked.");
  });

  it("clears the session user's DEK even when globalState lost lastUserId", async () => {
    const token = makeJwt({ sub: "user-2", email: "user2@example.com", email_verified: true });
    const ctx = makeContext();
    const { setAppSession, executeLogoutAppSession } = await import("../src/app-auth.js");
    const { storeDek, dekSecretKey } = await import("../src/e2e/dek-storage.js");

    await setAppSession(ctx as never, token);
    await storeDek(ctx as never, "user-2", 1, Buffer.alloc(32, 9));

    showWarningMessageMock.mockResolvedValue("Log out");
    await executeLogoutAppSession(ctx as never);

    expect(ctx._secretsStore.has(dekSecretKey("user-2", 1))).toBe(false);
  });

  it("keeps the session and reports an error when the stored key cannot be removed", async () => {
    const token = makeJwt({ sub: "user-3", email: "user3@example.com", email_verified: true });
    const ctx = makeContext();
    const { setAppSession, getAppSession, executeLogoutAppSession } = await import(
      "../src/app-auth.js"
    );
    const { storeDek, rememberDekVersion, dekSecretKey } = await import(
      "../src/e2e/dek-storage.js"
    );

    await setAppSession(ctx as never, token);
    await storeDek(ctx as never, "user-3", 1, Buffer.alloc(32, 3));
    await rememberDekVersion(ctx as never, "user-3", 1);
    const realDelete = ctx.secrets.delete;
    ctx.secrets.delete = async (key: string) => {
      if (key === dekSecretKey("user-3", 1)) {
        return;
      }
      await realDelete(key);
    };

    showWarningMessageMock.mockResolvedValue("Log out");
    await executeLogoutAppSession(ctx as never);

    expect(await getAppSession(ctx as never)).toBe(token);
    expect(showErrorMessageMock).toHaveBeenCalled();
    expect(showInformationMessageMock).not.toHaveBeenCalledWith(
      "Logged out of Cursor Sync storage."
    );
  });
});
