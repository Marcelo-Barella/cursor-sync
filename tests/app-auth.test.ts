// @ts-nocheck
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";

const appendLineMock = vi.fn();
const showMock = vi.fn();
const showErrorMessageMock = vi.fn();
const openExternalMock = vi.fn().mockResolvedValue(true);
const registerUriHandlerMock = vi.fn(() => ({ dispose: () => {} }));

const getAppApiUrlMock = vi.hoisted(() =>
  vi.fn(() => "https://api-staging.cursor-sync.com")
);
const getAppWebsiteUrlMock = vi.hoisted(() =>
  vi.fn(() => "https://staging.cursor-sync.com")
);
const refreshSidebarMock = vi.hoisted(() => vi.fn());

const testRedirectUri = "cursor://MarceloBarella.cursor-sync/auth";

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
    showInformationMessage: vi.fn(),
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
    asExternalUri: async (uri: { with: (parts: { authority?: string }) => unknown; toString: () => string }) =>
      uri.with({ authority: "marcelobarella.cursor-sync" }),
    openExternal: (...args: unknown[]) => openExternalMock(...args),
    clipboard: {
      writeText: vi.fn().mockResolvedValue(undefined),
    },
  },
}));

const loadSyncHistoryMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));
const loadSyncStateMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock("../src/diagnostics.js", () => ({
  getLogger: () => ({
    appendLine: appendLineMock,
    show: showMock,
  }),
  loadSyncHistory: loadSyncHistoryMock,
  loadSyncState: loadSyncStateMock,
}));

vi.mock("../src/sync-operation.js", () => ({
  releaseSyncLatchForAuthRetry: vi.fn().mockResolvedValue(undefined),
  isSyncOperationActive: vi.fn().mockReturnValue(false),
}));

function makeAuthUri(
  extensionId: string,
  query: string,
  path = "/auth"
): vscode.Uri {
  return {
    scheme: "cursor",
    authority: extensionId,
    path,
    query,
  } as vscode.Uri;
}

function makeSecretsContext(options?: {
  store?: (key: string, value: string) => Promise<void>;
  get?: (key: string) => Promise<string | undefined>;
  delete?: (key: string) => Promise<void>;
}) {
  const secretsStore = new Map<string, string>();
  return {
    secrets: {
      get: options?.get ?? (async (key: string) => secretsStore.get(key)),
      store:
        options?.store ??
        (async (key: string, value: string) => {
          secretsStore.set(key, value);
        }),
      delete:
        options?.delete ??
        (async (key: string) => {
          secretsStore.delete(key);
        }),
    },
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

describe("app-auth URI helpers", () => {
  it("extracts code from callback query", async () => {
    const { extractAuthCodeFromUri } = await import("../src/app-auth.js");
    const uri = makeAuthUri("MarceloBarella.cursor-sync", "code=abc123&state=ignored");
    expect(extractAuthCodeFromUri(uri)).toBe("abc123");
  });

  it("returns undefined when code is missing", async () => {
    const { extractAuthCodeFromUri } = await import("../src/app-auth.js");
    const uri = makeAuthUri("MarceloBarella.cursor-sync", "state=only");
    expect(extractAuthCodeFromUri(uri)).toBeUndefined();
  });

  it("returns undefined when code is empty", async () => {
    const { extractAuthCodeFromUri } = await import("../src/app-auth.js");
    const uri = makeAuthUri("MarceloBarella.cursor-sync", "code=");
    expect(extractAuthCodeFromUri(uri)).toBeUndefined();
  });

  it("trims whitespace from code", async () => {
    const { extractAuthCodeFromUri } = await import("../src/app-auth.js");
    const uri = makeAuthUri("MarceloBarella.cursor-sync", "code=%20xyz%20");
    expect(extractAuthCodeFromUri(uri)).toBe("xyz");
  });

  it("matches auth callback path for extension id", async () => {
    const { isAuthCallbackUri } = await import("../src/app-auth.js");
    const extensionId = "MarceloBarella.cursor-sync";
    const uri = makeAuthUri(extensionId, "code=1");
    expect(isAuthCallbackUri(uri, extensionId)).toBe(true);
  });

  it("matches auth callback when authority casing differs", async () => {
    const { isAuthCallbackUri } = await import("../src/app-auth.js");
    const extensionId = "MarceloBarella.cursor-sync";
    const uri = makeAuthUri("marcelobarella.cursor-sync", "code=1");
    expect(isAuthCallbackUri(uri, extensionId)).toBe(true);
  });

  it("rejects wrong path", async () => {
    const { isAuthCallbackUri } = await import("../src/app-auth.js");
    const extensionId = "MarceloBarella.cursor-sync";
    const uri = makeAuthUri(extensionId, "code=1", "/other");
    expect(isAuthCallbackUri(uri, extensionId)).toBe(false);
  });

  it("rejects wrong authority", async () => {
    const { isAuthCallbackUri } = await import("../src/app-auth.js");
    const uri = makeAuthUri("other.publisher", "code=1");
    expect(isAuthCallbackUri(uri, "MarceloBarella.cursor-sync")).toBe(false);
  });

  it("finds auth callback in --open-url argv", async () => {
    const { findAuthCallbackUriInArgv, extractAuthCodeFromUri } = await import(
      "../src/app-auth.js"
    );
    const uri = findAuthCallbackUriInArgv(
      ["cursor", "--open-url", "cursor://marcelobarella.cursor-sync/auth?code=argv-code"],
      "MarceloBarella.cursor-sync"
    );
    expect(uri).toBeDefined();
    expect(extractAuthCodeFromUri(uri!)).toBe("argv-code");
  });

  it("buildAuthRedirectUri uses asExternalUri result without rewriting authority", async () => {
    const { buildAuthRedirectUri } = await import("../src/app-auth.js");
    const redirectUri = await buildAuthRedirectUri({
      extension: { id: "MarceloBarella.cursor-sync" },
    } as never);
    expect(redirectUri).toBe("cursor://MarceloBarella.cursor-sync/auth");
  });

  it("formatOAuthRedirectUri strips windowId and canonicalizes extension authority", async () => {
    const { formatOAuthRedirectUri } = await import("../src/app-auth.js");
    const vscode = await import("vscode");
    const uri = vscode.Uri.parse(
      "cursor://marcelobarella.cursor-sync/auth?windowId=42&state=keep"
    );
    expect(formatOAuthRedirectUri(uri, "MarceloBarella.cursor-sync")).toBe(
      "cursor://MarceloBarella.cursor-sync/auth?state=keep"
    );
  });

  it("isAuthCallbackUri accepts /auth with optional trailing slash", async () => {
    const { isAuthCallbackUri } = await import("../src/app-auth.js");
    const vscode = await import("vscode");
    expect(
      isAuthCallbackUri(
        vscode.Uri.parse("cursor://MarceloBarella.cursor-sync/auth/"),
        "MarceloBarella.cursor-sync"
      )
    ).toBe(true);
    expect(
      isAuthCallbackUri(
        vscode.Uri.parse("vscode://marcelobarella.cursor-sync/auth"),
        "MarceloBarella.cursor-sync"
      )
    ).toBe(true);
  });

  it("rejects callback URIs that include token query params", async () => {
    const { parseAuthCallbackUriFromString } = await import("../src/app-auth.js");
    const uri = parseAuthCallbackUriFromString(
      "cursor://MarceloBarella.cursor-sync/auth?code=abc&token=jwt-leak",
      "MarceloBarella.cursor-sync"
    );
    expect(uri).toBeUndefined();
  });
});

describe("app-auth sign-in URL and state", () => {
  beforeEach(() => {
    vi.resetModules();
    showErrorMessageMock.mockReset();
    openExternalMock.mockReset();
    openExternalMock.mockResolvedValue(true);
    registerUriHandlerMock.mockClear();
    getAppApiUrlMock.mockReset();
    getAppApiUrlMock.mockReturnValue("https://api-staging.cursor-sync.com");
    getAppWebsiteUrlMock.mockReset();
    getAppWebsiteUrlMock.mockReturnValue("https://staging.cursor-sync.com");
  });

  it("buildSignInUrl uses website sign-in path with redirect_uri and state", async () => {
    const { buildSignInUrl } = await import("../src/app-auth.js");
    const url = buildSignInUrl(
      "https://staging.cursor-sync.com/",
      "cursor://MarceloBarella.cursor-sync/auth",
      "nonce-123"
    );
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe("https://staging.cursor-sync.com/sign-in");
    expect(parsed.searchParams.get("redirect_uri")).toBe(
      "cursor://MarceloBarella.cursor-sync/auth"
    );
    expect(parsed.searchParams.get("state")).toBe("nonce-123");
  });

  it("executeLoginToCursorSync still opens paste-code input when openExternal returns false", async () => {
    openExternalMock.mockResolvedValue(false);
    const vscode = await import("vscode");
    vi.mocked(vscode.window.showInputBox).mockClear();
    const { executeLoginToCursorSync } = await import("../src/app-auth.js");

    await executeLoginToCursorSync({
      extension: { id: "MarceloBarella.cursor-sync" },
      globalState: {
        get: () => undefined,
        update: async () => {},
      },
      secrets: {
        get: async () => undefined,
        store: async () => {},
        delete: async () => {},
      },
    } as never);

    expect(openExternalMock).toHaveBeenCalledTimes(1);
    expect(vscode.env.clipboard.writeText).toHaveBeenCalled();
    expect(vscode.window.showInputBox).toHaveBeenCalled();
  });

  it("executeLoginToCursorSync opens configured website sign-in URL", async () => {
    const { executeLoginToCursorSync } = await import("../src/app-auth.js");
    await executeLoginToCursorSync({
      extension: { id: "MarceloBarella.cursor-sync" },
      globalState: {
        get: () => undefined,
        update: async () => {},
      },
      secrets: {
        get: async () => undefined,
        store: async () => {},
        delete: async () => {},
      },
    } as never);

    expect(getAppWebsiteUrlMock).toHaveBeenCalled();
    expect(openExternalMock).toHaveBeenCalledTimes(1);
    const opened = String(openExternalMock.mock.calls[0]?.[0]);
    const parsed = new URL(opened);
    expect(parsed.pathname).toBe("/sign-in");
    expect(parsed.searchParams.get("redirect_uri")).toBe(
      "cursor://MarceloBarella.cursor-sync/auth"
    );
    expect(parsed.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("consumeAuthHandoffForExchange rejects reused state nonce", async () => {
    const {
      storePendingAuthHandoff,
      verifyAuthHandoff,
      consumeAuthHandoffForExchange,
    } = await import("../src/app-auth.js");
    storePendingAuthHandoff(testRedirectUri, "once-state");
    expect(verifyAuthHandoff("once-state")).toEqual({
      ok: true,
      redirectUri: testRedirectUri,
    });
    expect(consumeAuthHandoffForExchange("once-state")).toBe(true);
    storePendingAuthHandoff(testRedirectUri, "once-state");
    expect(verifyAuthHandoff("once-state")).toEqual({
      ok: false,
      message: "No login in progress. Start sign-in again.",
    });
  });

  it("verifyAuthHandoff accepts a matching nonce until consumed", async () => {
    const {
      storePendingAuthHandoff,
      verifyAuthHandoff,
      consumeAuthHandoffForExchange,
    } = await import("../src/app-auth.js");
    const now = 1_700_000_000_000;
    storePendingAuthHandoff(testRedirectUri, "expected-state", now);
    expect(verifyAuthHandoff("expected-state", now + 1000)).toEqual({
      ok: true,
      redirectUri: testRedirectUri,
    });
    expect(consumeAuthHandoffForExchange("expected-state")).toBe(true);
    expect(verifyAuthHandoff("expected-state", now + 2000)).toEqual({
      ok: false,
      message: "No login in progress. Start sign-in again.",
    });
  });

  it("verifyAuthHandoff rejects missing state", async () => {
    const { storePendingAuthHandoff, verifyAuthHandoff } = await import("../src/app-auth.js");
    storePendingAuthHandoff(testRedirectUri, "expected-state");
    expect(verifyAuthHandoff(undefined)).toEqual({
      ok: false,
      message: "Login callback did not include state.",
    });
  });

  it("verifyAuthHandoff rejects mismatched state", async () => {
    const { storePendingAuthHandoff, verifyAuthHandoff } = await import("../src/app-auth.js");
    storePendingAuthHandoff(testRedirectUri, "expected-state");
    expect(verifyAuthHandoff("other-state")).toEqual({
      ok: false,
      message: "Login state did not match. Start sign-in again.",
    });
    expect(verifyAuthHandoff("expected-state")).toEqual({
      ok: true,
      redirectUri: testRedirectUri,
    });
  });

  it("verifyAuthHandoff rejects expired state", async () => {
    const { storePendingAuthHandoff, verifyAuthHandoff, AUTH_STATE_TTL_MS } = await import(
      "../src/app-auth.js"
    );
    const now = 1_700_000_000_000;
    storePendingAuthHandoff(testRedirectUri, "expected-state", now);
    expect(verifyAuthHandoff("expected-state", now + AUTH_STATE_TTL_MS + 1)).toEqual({
      ok: false,
      message: "Login state expired. Start sign-in again.",
    });
  });

  it("handleAuthCallbackUri allows retry after callback missing code", async () => {
    const { storePendingAuthHandoff, registerAppAuthUriHandler, consumePendingAuthCallback } =
      await import("../src/app-auth.js");
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ token: "jwt-after-missing-code" }),
    });
    vi.stubGlobal("fetch", fetchMock);
    storePendingAuthHandoff(testRedirectUri, "expected-state");
    const ctx = {
      extension: { id: "MarceloBarella.cursor-sync" },
      subscriptions: [] as unknown[],
    };
    registerAppAuthUriHandler(ctx as never);
    consumePendingAuthCallback(ctx as never);

    latestUriHandler().handleUri(
      makeAuthUri("MarceloBarella.cursor-sync", "state=expected-state")
    );
    expect(showErrorMessageMock).toHaveBeenCalledWith(
      "Login callback did not include a code."
    );

    latestUriHandler().handleUri(
      makeAuthUri("MarceloBarella.cursor-sync", "code=good-code&state=expected-state")
    );
    await vi.waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/auth/token"))
      ).toHaveLength(1)
    );
    vi.unstubAllGlobals();
  });

  it("formatAuthCallbackUri uses host uriScheme (vscode vs cursor)", async () => {
    const { formatAuthCallbackUri } = await import("../src/app-auth.js");
    expect(formatAuthCallbackUri("cursor", "MarceloBarella.cursor-sync")).toBe(
      "cursor://MarceloBarella.cursor-sync/auth"
    );
    expect(formatAuthCallbackUri("vscode", "MarceloBarella.cursor-sync")).toBe(
      "vscode://MarceloBarella.cursor-sync/auth"
    );
  });

  it("handleAuthCallbackUri rejects callback when state does not match", async () => {
    const { storePendingAuthHandoff, registerAppAuthUriHandler, consumePendingAuthCallback } =
      await import("../src/app-auth.js");
    storePendingAuthHandoff(testRedirectUri, "expected-state");
    const ctx = {
      extension: { id: "MarceloBarella.cursor-sync" },
      subscriptions: [] as unknown[],
    };
    registerAppAuthUriHandler(ctx as never);
    consumePendingAuthCallback(ctx as never);

    latestUriHandler().handleUri(
      makeAuthUri("MarceloBarella.cursor-sync", "code=abc&state=wrong-state")
    );

    expect(showErrorMessageMock).toHaveBeenCalledWith(
      "Login state did not match. Start sign-in again."
    );
  });

  it("handleAuthCallbackUri rejects token in callback URL", async () => {
    const { storePendingAuthHandoff, registerAppAuthUriHandler, consumePendingAuthCallback } =
      await import("../src/app-auth.js");
    storePendingAuthHandoff(testRedirectUri, "expected-state");
    const ctx = {
      extension: { id: "MarceloBarella.cursor-sync" },
      subscriptions: [] as unknown[],
    };
    registerAppAuthUriHandler(ctx as never);
    consumePendingAuthCallback(ctx as never);

    latestUriHandler().handleUri(
      makeAuthUri(
        "MarceloBarella.cursor-sync",
        "code=abc&state=expected-state&token=must-not-use"
      )
    );

    expect(showErrorMessageMock).toHaveBeenCalledWith(
      "Login callback must not include a token in the URL. Complete sign-in with the one-time code flow."
    );
  });
});

describe("app-auth session storage", () => {
  beforeEach(() => {
    vi.resetModules();
    appendLineMock.mockReset();
    showMock.mockReset();
    registerUriHandlerMock.mockClear();
    getAppApiUrlMock.mockReset();
    getAppApiUrlMock.mockReturnValue("https://api-staging.cursor-sync.com");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("stores session token from POST /auth/token", async () => {
    const secretsStore = new Map<string, string>();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ token: "jwt-session-token" }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const { exchangeCodeForSessionToken, setAppSession, getAppSession } =
      await import("../src/app-auth.js");
    const ctx = makeSecretsContext({
      store: async (key, value) => {
        secretsStore.set(key, value);
      },
      get: async (key) => secretsStore.get(key),
    });

    const token = await exchangeCodeForSessionToken(
      "https://api-staging.cursor-sync.com",
      "one-time"
    );
    expect(token).toBe("jwt-session-token");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api-staging.cursor-sync.com/auth/token",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ code: "one-time" }),
      })
    );

    await setAppSession(ctx as never, token);
    expect(await getAppSession(ctx as never)).toBe("jwt-session-token");
    expect(appendLineMock).toHaveBeenCalledWith(
      expect.stringContaining("App session: storing to SecretStorage")
    );
    expect(appendLineMock).toHaveBeenCalledWith(
      expect.stringContaining("App session: SecretStorage store completed")
    );

    vi.unstubAllGlobals();
  });

  it("surfaces network failures as connectivity errors, not auth rejection", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));

    const { exchangeCodeForSessionToken } = await import("../src/app-auth.js");
    await expect(
      exchangeCodeForSessionToken("https://api-staging.cursor-sync.com", "code")
    ).rejects.toThrow(/Could not reach Cursor Sync API/);

    vi.unstubAllGlobals();
  });

  it("completeLoginWithCode exchanges code against configured apiUrl", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ token: "jwt-from-api" }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const { storePendingAuthHandoff, registerAppAuthUriHandler, consumePendingAuthCallback } =
      await import("../src/app-auth.js");
    storePendingAuthHandoff(testRedirectUri, "state-ok");
    const ctx = makeSecretsContext();
    const extCtx = {
      ...ctx,
      extension: { id: "MarceloBarella.cursor-sync" },
      subscriptions: [] as unknown[],
    };
    registerAppAuthUriHandler(extCtx as never);
    consumePendingAuthCallback(extCtx as never);

    latestUriHandler().handleUri(
      makeAuthUri("MarceloBarella.cursor-sync", "code=exchange-me&state=state-ok")
    );
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());

    expect(getAppApiUrlMock).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api-staging.cursor-sync.com/auth/token",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          code: "exchange-me",
          redirect_uri: testRedirectUri,
        }),
      })
    );

    vi.unstubAllGlobals();
  });

  describe("callback after an editor restart", () => {
    async function restartWithPersistedHandoff(issuedAtMs = Date.now()) {
      const globalStore = new Map<string, unknown>();
      const extCtx = {
        ...makeSecretsContext(),
        extension: { id: "MarceloBarella.cursor-sync" },
        globalState: {
          get: (key: string) => globalStore.get(key),
          update: async (key: string, value: unknown) => {
            globalStore.set(key, value);
          },
        },
        subscriptions: [] as unknown[],
      };
      const beforeRestart = await import("../src/app-auth.js");
      beforeRestart.storePendingAuthHandoff(
        testRedirectUri,
        "persisted-state",
        issuedAtMs,
        extCtx as never
      );

      vi.resetModules();
      showErrorMessageMock.mockReset();
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ token: "jwt-after-restart" }),
      });
      vi.stubGlobal("fetch", fetchMock);
      const afterRestart = await import("../src/app-auth.js");
      afterRestart.registerAppAuthUriHandler(extCtx as never);
      afterRestart.consumePendingAuthCallback(extCtx as never);
      return { fetchMock };
    }

    function tokenExchangeCalls(fetchMock: ReturnType<typeof vi.fn>) {
      return fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/auth/token"));
    }

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("exchanges the code once using the persisted state", async () => {
      const { fetchMock } = await restartWithPersistedHandoff();
      const uri = makeAuthUri(
        "MarceloBarella.cursor-sync",
        "code=cold-code&state=persisted-state"
      );

      latestUriHandler().handleUri(uri);
      await vi.waitFor(() => expect(tokenExchangeCalls(fetchMock)).toHaveLength(1));
      expect(tokenExchangeCalls(fetchMock)[0]?.[1]).toMatchObject({
        body: JSON.stringify({ code: "cold-code", redirect_uri: testRedirectUri }),
      });

      latestUriHandler().handleUri(uri);
      expect(showErrorMessageMock).toHaveBeenCalledWith(
        "No login in progress. Start sign-in again."
      );
      expect(tokenExchangeCalls(fetchMock)).toHaveLength(1);
    });

    it("rejects a mismatched state but keeps persisted handoff for retry", async () => {
      const { fetchMock } = await restartWithPersistedHandoff();

      latestUriHandler().handleUri(
        makeAuthUri("MarceloBarella.cursor-sync", "code=x&state=wrong-state")
      );
      expect(showErrorMessageMock).toHaveBeenCalledWith(
        "Login state did not match. Start sign-in again."
      );

      latestUriHandler().handleUri(
        makeAuthUri("MarceloBarella.cursor-sync", "code=cold-retry&state=persisted-state")
      );
      await vi.waitFor(() => expect(tokenExchangeCalls(fetchMock)).toHaveLength(1));
      expect(tokenExchangeCalls(fetchMock)[0]?.[1]).toMatchObject({
        body: JSON.stringify({ code: "cold-retry", redirect_uri: testRedirectUri }),
      });
    });

    it("rejects an expired persisted handoff", async () => {
      const { fetchMock } = await restartWithPersistedHandoff(Date.now() - 11 * 60 * 1000);

      latestUriHandler().handleUri(
        makeAuthUri("MarceloBarella.cursor-sync", "code=x&state=persisted-state")
      );
      expect(showErrorMessageMock).toHaveBeenCalledWith(
        "No login in progress. Start sign-in again."
      );
      expect(tokenExchangeCalls(fetchMock)).toHaveLength(0);
    });
  });

  it("executeEnterAppAuthCode exchanges pasted code with persisted redirect_uri", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ token: "jwt-paste" }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const vscode = await import("vscode");
    vi.spyOn(vscode.window, "showInputBox").mockResolvedValue("paste-code-123");

    const handoffStore = new Map<string, unknown>();
    const ctx = makeSecretsContext();
    const extCtx = {
      ...ctx,
      extension: { id: "MarceloBarella.cursor-sync" },
      globalState: {
        get: (key: string) => handoffStore.get(key),
        update: async (key: string, value: unknown) => {
          handoffStore.set(key, value);
        },
      },
      subscriptions: [] as unknown[],
    };

    const { storePendingAuthHandoff, executeEnterAppAuthCode } = await import(
      "../src/app-auth.js"
    );
    storePendingAuthHandoff(testRedirectUri, "browser-state", Date.now(), extCtx as never);

    await executeEnterAppAuthCode(extCtx as never);

    expect(refreshSidebarMock).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api-staging.cursor-sync.com/auth/token",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          code: "paste-code-123",
          redirect_uri: testRedirectUri,
        }),
      })
    );

    vi.unstubAllGlobals();
  });

  it("uses in-memory session when secrets.store throws", async () => {
    const { setAppSession, getAppSession } = await import("../src/app-auth.js");
    const ctx = makeSecretsContext({
      store: async () => {
        throw new Error("encryptString failed");
      },
    });

    await setAppSession(ctx as never, "jwt-in-memory");
    expect(await getAppSession(ctx as never)).toBe("jwt-in-memory");
    expect(appendLineMock).toHaveBeenCalled();
  });

  it("uses in-memory session when secrets.store hangs", async () => {
    vi.useFakeTimers();
    const { setAppSession, getAppSession } = await import("../src/app-auth.js");
    const ctx = makeSecretsContext({
      store: () => new Promise(() => {}),
    });

    const pending = setAppSession(ctx as never, "jwt-hung");
    await vi.advanceTimersByTimeAsync(2000);
    await pending;

    expect(await getAppSession(ctx as never)).toBe("jwt-hung");
    expect(appendLineMock).toHaveBeenCalled();
  });

  it("clears in-memory session on clearAppSession", async () => {
    const { setAppSession, getAppSession, clearAppSession } = await import(
      "../src/app-auth.js"
    );
    const ctx = makeSecretsContext({
      store: async () => {
        throw new Error("encryptString failed");
      },
    });

    await setAppSession(ctx as never, "jwt-clear-me");
    await clearAppSession(ctx as never);
    expect(await getAppSession(ctx as never)).toBeUndefined();
  });
});
