// @ts-nocheck
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type * as vscode from "vscode";

const appendLineMock = vi.fn();
const showMock = vi.fn();
const showErrorMessageMock = vi.fn();
const showInformationMessageMock = vi.fn();
const openExternalMock = vi.fn().mockResolvedValue(true);
const asExternalUriMock = vi.fn();
const registerUriHandlerMock = vi.fn(() => ({ dispose: () => {} }));
const argvState = vi.hoisted(() => ({ argv: ["Cursor"] as string[] }));

const getAppApiUrlMock = vi.hoisted(() =>
  vi.fn(() => "https://api-staging.cursor-sync.com")
);
const getAppWebsiteUrlMock = vi.hoisted(() =>
  vi.fn(() => "https://staging.cursor-sync.com")
);
const refreshSidebarMock = vi.hoisted(() => vi.fn());

const extensionId = "MarceloBarella.cursor-sync";
const testRedirectUri = "cursor://MarceloBarella.cursor-sync/auth";
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

vi.mock("../src/os-runtime.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/os-runtime.js")>();
  return {
    ...original,
    nodePlatform: () => "darwin",
    nodeProcessArgv: () => argvState.argv,
  };
});

vi.mock("../src/config/urls.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/config/urls.js")>();
  return {
    ...original,
    getAppApiUrl: getAppApiUrlMock,
    getAppWebsiteUrl: getAppWebsiteUrlMock,
  };
});

vi.mock("../src/sidebar/index.js", () => ({
  refreshSidebar: refreshSidebarMock,
}));

vi.mock("../src/sync-context.js", () => ({
  refreshSyncCommandContextsAndStatusBar: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("vscode", () => ({
  commands: {
    executeCommand: vi.fn().mockResolvedValue(undefined),
    registerCommand: vi.fn(() => ({ dispose: () => {} })),
    getCommands: vi.fn().mockResolvedValue([]),
  },
  workspace: {
    getConfiguration: () => ({
      get: <T>(_key: string, defaultValue?: T) => defaultValue,
      inspect: () => undefined,
    }),
  },
  window: {
    showInformationMessage: (...args: unknown[]) => showInformationMessageMock(...args),
    showWarningMessage: vi.fn().mockResolvedValue(undefined),
    showErrorMessage: (...args: unknown[]) => showErrorMessageMock(...args),
    showInputBox: vi.fn().mockResolvedValue(undefined),
    registerUriHandler: (...args: unknown[]) => registerUriHandlerMock(...args),
  },
  Uri: {
    parse: (value: string) => {
      const match = value.match(/^([^:/?#]+):\/\/([^/?#]+)(\/[^?#]*)?(?:\?([^#]*))?/);
      if (!match) {
        throw new Error(`Invalid URI: ${value}`);
      }
      const uri = {
        scheme: match[1],
        authority: match[2],
        path: match[3] ?? "",
        query: match[4] ?? "",
        toString() {
          const query = this.query ? `?${this.query}` : "";
          return `${this.scheme}://${this.authority}${this.path}${query}`;
        },
        with(parts: { authority?: string; scheme?: string; path?: string; query?: string }) {
          return {
            ...this,
            scheme: parts.scheme ?? this.scheme,
            authority: parts.authority ?? this.authority,
            path: parts.path ?? this.path,
            query: parts.query ?? this.query,
            toString: this.toString,
            with: this.with,
          };
        },
      };
      return uri;
    },
  },
  env: {
    uriScheme: "cursor",
    asExternalUri: (...args: unknown[]) => asExternalUriMock(...args),
    openExternal: (...args: unknown[]) => openExternalMock(...args),
    clipboard: {
      writeText: vi.fn().mockResolvedValue(undefined),
    },
  },
}));

vi.mock("../src/diagnostics.js", () => ({
  getLogger: () => ({
    appendLine: appendLineMock,
    show: showMock,
  }),
}));

vi.mock("../src/sync-operation.js", () => ({
  releaseSyncLatchForAuthRetry: vi.fn().mockResolvedValue(undefined),
  isSyncOperationActive: vi.fn().mockReturnValue(false),
}));

function makeAuthUri(
  authority: string,
  query: string,
  path = "/auth",
  scheme = "cursor"
): vscode.Uri {
  return {
    scheme,
    authority,
    path,
    query,
  } as vscode.Uri;
}

function makeHandoffContext(handoffStore = new Map<string, unknown>()) {
  const secretsStore = new Map<string, string>();
  return {
    extension: { id: extensionId },
    subscriptions: [] as unknown[],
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
      get: (key: string) => handoffStore.get(key),
      update: async (key: string, value: unknown) => {
        if (value === undefined) {
          handoffStore.delete(key);
        } else {
          handoffStore.set(key, value);
        }
      },
    },
    _handoffStore: handoffStore,
    _secretsStore: secretsStore,
  };
}

function latestUriHandler(): { handleUri: (uri: vscode.Uri) => void } {
  const registered = registerUriHandlerMock.mock.calls.at(-1)?.[0] as {
    handleUri: (uri: vscode.Uri) => void;
  };
  if (!registered) {
    throw new Error("URI handler was not registered");
  }
  return registered;
}

async function darwinAsExternalUri(uri: {
  authority: string;
  path: string;
  scheme: string;
  query: string;
  with: (parts: { authority?: string; query?: string }) => unknown;
}) {
  return uri.with({
    authority: uri.authority.toLowerCase(),
    query: "windowId=1",
  });
}

describe("darwin app-auth URI scheme and asExternalUri", () => {
  beforeEach(() => {
    vi.resetModules();
    showErrorMessageMock.mockReset();
    showInformationMessageMock.mockReset();
    openExternalMock.mockReset();
    openExternalMock.mockResolvedValue(true);
    asExternalUriMock.mockReset();
    asExternalUriMock.mockImplementation(darwinAsExternalUri);
    registerUriHandlerMock.mockClear();
    argvState.argv = ["Cursor"];
    getAppApiUrlMock.mockReset();
    getAppApiUrlMock.mockReturnValue("https://api-staging.cursor-sync.com");
    getAppWebsiteUrlMock.mockReset();
    getAppWebsiteUrlMock.mockReturnValue("https://staging.cursor-sync.com");
  });

  it("buildAuthRedirectUri uses cursor scheme from asExternalUri and strips windowId", async () => {
    const { buildAuthRedirectUri } = await import("../src/app-auth.js");
    const redirectUri = await buildAuthRedirectUri({
      extension: { id: extensionId },
    } as never);
    expect(asExternalUriMock).toHaveBeenCalledTimes(1);
    const requested = asExternalUriMock.mock.calls[0]?.[0] as { toString: () => string };
    expect(requested.toString()).toBe(testRedirectUri);
    expect(redirectUri).toBe(testRedirectUri);
  });

  it("buildAuthRedirectUri falls back to the cursor callback URI when asExternalUri rejects", async () => {
    asExternalUriMock.mockRejectedValue(new Error("asExternalUri unavailable"));
    const { buildAuthRedirectUri } = await import("../src/app-auth.js");
    const redirectUri = await buildAuthRedirectUri({
      extension: { id: extensionId },
    } as never);
    expect(redirectUri).toBe(testRedirectUri);
  });

  it("formatAuthCallbackUri lowercases the host uriScheme", async () => {
    const { formatAuthCallbackUri } = await import("../src/app-auth.js");
    expect(formatAuthCallbackUri("Cursor", extensionId)).toBe(testRedirectUri);
    expect(formatAuthCallbackUri("VSCODE", extensionId)).toBe(
      "vscode://MarceloBarella.cursor-sync/auth"
    );
  });

  it("executeLoginToCursorSync opens a sign-in URL whose redirect_uri is the darwin callback", async () => {
    const { executeLoginToCursorSync } = await import("../src/app-auth.js");
    await executeLoginToCursorSync(makeHandoffContext() as never);

    expect(openExternalMock).toHaveBeenCalledTimes(1);
    const opened = String(openExternalMock.mock.calls[0]?.[0]);
    const parsed = new URL(opened);
    expect(parsed.searchParams.get("redirect_uri")).toBe(testRedirectUri);
    expect(parsed.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe("darwin deep links and argv", () => {
  beforeEach(() => {
    vi.resetModules();
    registerUriHandlerMock.mockClear();
    argvState.argv = ["Cursor"];
  });

  it("matches LaunchServices callbacks with lowercase authority and trailing slash", async () => {
    const { isAuthCallbackUri } = await import("../src/app-auth.js");
    expect(
      isAuthCallbackUri(
        makeAuthUri("marcelobarella.cursor-sync", "code=1", "/auth/"),
        extensionId
      )
    ).toBe(true);
  });

  it("matches callback paths delivered without a leading slash", async () => {
    const { isAuthCallbackUri } = await import("../src/app-auth.js");
    expect(isAuthCallbackUri(makeAuthUri(extensionId, "code=1", "auth"), extensionId)).toBe(
      true
    );
  });

  it("finds a bare cursor:// callback the way macOS open delivers it", async () => {
    const { findAuthCallbackUriInArgv, extractAuthCodeFromUri, extractAuthStateFromUri } =
      await import("../src/app-auth.js");
    const uri = findAuthCallbackUriInArgv(
      [
        "/Applications/Cursor.app/Contents/MacOS/Cursor",
        "cursor://marcelobarella.cursor-sync/auth?code=mac-code&state=mac-state",
      ],
      extensionId
    );
    expect(uri).toBeDefined();
    expect(extractAuthCodeFromUri(uri!)).toBe("mac-code");
    expect(extractAuthStateFromUri(uri!)).toBe("mac-state");
  });

  it("finds a quoted --open-url callback", async () => {
    const { findAuthCallbackUriInArgv, extractAuthCodeFromUri } = await import(
      "../src/app-auth.js"
    );
    const uri = findAuthCallbackUriInArgv(
      [
        "Cursor",
        "--open-url",
        '"cursor://MarceloBarella.cursor-sync/auth?code=quoted-code"',
      ],
      extensionId
    );
    expect(uri).toBeDefined();
    expect(extractAuthCodeFromUri(uri!)).toBe("quoted-code");
  });

  it("finds --open-url= callback form", async () => {
    const { findAuthCallbackUriInArgv, extractAuthCodeFromUri } = await import(
      "../src/app-auth.js"
    );
    const uri = findAuthCallbackUriInArgv(
      ["Cursor", "--open-url=cursor://marcelobarella.cursor-sync/auth/?code=eq-code"],
      extensionId
    );
    expect(uri).toBeDefined();
    expect(extractAuthCodeFromUri(uri!)).toBe("eq-code");
  });

  it("holds a callback that arrives before activation is ready", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ token: "jwt-pending" }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const {
      storePendingAuthHandoff,
      registerAppAuthUriHandler,
      consumePendingAuthCallback,
    } = await import("../src/app-auth.js");
    storePendingAuthHandoff(testRedirectUri, "pending-state");
    const ctx = makeHandoffContext();
    registerAppAuthUriHandler(ctx as never);
    latestUriHandler().handleUri(
      makeAuthUri(extensionId, "code=pending-code&state=pending-state")
    );
    expect(fetchMock).not.toHaveBeenCalled();

    consumePendingAuthCallback(ctx as never);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api-staging.cursor-sync.com/auth/token",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          code: "pending-code",
          redirect_uri: testRedirectUri,
        }),
      })
    );

    vi.unstubAllGlobals();
  });
});

describe("darwin OTC handoff after reload", () => {
  beforeEach(() => {
    vi.resetModules();
    showErrorMessageMock.mockReset();
    registerUriHandlerMock.mockClear();
    argvState.argv = ["Cursor"];
    getAppApiUrlMock.mockReset();
    getAppApiUrlMock.mockReturnValue("https://api-staging.cursor-sync.com");
    refreshSidebarMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("URI callback restores persisted state after in-memory handoff is gone", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ token: "jwt-reload" }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const handoffStore = new Map<string, unknown>();
    const first = await import("../src/app-auth.js");
    const ctx = makeHandoffContext(handoffStore);
    first.storePendingAuthHandoff(
      testRedirectUri,
      "reload-state",
      Date.now(),
      ctx as never
    );
    await Promise.resolve();

    vi.resetModules();
    const second = await import("../src/app-auth.js");
    second.registerAppAuthUriHandler(ctx as never);
    second.consumePendingAuthCallback(ctx as never);
    latestUriHandler().handleUri(
      makeAuthUri(
        "marcelobarella.cursor-sync",
        "code=reload-code&state=reload-state",
        "/auth/"
      )
    );
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(showErrorMessageMock).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api-staging.cursor-sync.com/auth/token",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          code: "reload-code",
          redirect_uri: testRedirectUri,
        }),
      })
    );
  });

  it("consumePendingAuthCallback completes login from darwin argv after reload", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ token: "jwt-argv" }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const handoffStore = new Map<string, unknown>();
    const first = await import("../src/app-auth.js");
    const ctx = makeHandoffContext(handoffStore);
    first.storePendingAuthHandoff(
      testRedirectUri,
      "argv-state",
      Date.now(),
      ctx as never
    );
    await Promise.resolve();

    argvState.argv = [
      "/Applications/Cursor.app/Contents/MacOS/Cursor",
      "cursor://marcelobarella.cursor-sync/auth?code=argv-reload&state=argv-state",
    ];

    vi.resetModules();
    const second = await import("../src/app-auth.js");
    second.registerAppAuthUriHandler(ctx as never);
    second.consumePendingAuthCallback(ctx as never);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api-staging.cursor-sync.com/auth/token",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          code: "argv-reload",
          redirect_uri: testRedirectUri,
        }),
      })
    );
  });

  it("executeEnterAppAuthCode exchanges a pasted OTC with persisted redirect_uri after reload", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ token: "jwt-otc" }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const handoffStore = new Map<string, unknown>();
    const first = await import("../src/app-auth.js");
    const ctx = makeHandoffContext(handoffStore);
    first.storePendingAuthHandoff(
      testRedirectUri,
      "otc-state",
      Date.now(),
      ctx as never
    );
    await Promise.resolve();

    vi.resetModules();
    const vscode = await import("vscode");
    vi.spyOn(vscode.window, "showInputBox").mockResolvedValue("otc-paste-darwin");
    const second = await import("../src/app-auth.js");
    await second.executeEnterAppAuthCode(ctx as never);

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api-staging.cursor-sync.com/auth/token",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          code: "otc-paste-darwin",
          redirect_uri: testRedirectUri,
        }),
      })
    );
  });
});

describe("darwin package URI activation", () => {
  it("declares onUri activation and login, OTC, and logout commands", () => {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    expect(pkg.activationEvents).toContain("onUri");
    const commands = pkg.contributes.commands.map(
      (entry: { command: string }) => entry.command
    );
    expect(commands).toContain("cursorSync.loginToApp");
    expect(commands).toContain("cursorSync.enterAppAuthCode");
    expect(commands).toContain("cursorSync.app.logout");
  });
});
