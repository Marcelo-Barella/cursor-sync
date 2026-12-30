import { createHash, randomBytes } from "node:crypto";
import { nodeProcessArgv } from "./os-runtime.js";
import * as vscode from "vscode";
import {
  getAppApiUrl,
  getAppWebsiteUrl,
  isTrustedAppWebsiteUrl,
  InvalidAppApiUrlError,
  UntrustedAppApiOriginError,
} from "./config/urls.js";
import { appApiFetch } from "./app-api-http.js";
import { resolveAppSessionEmail } from "./app-session-identity.js";
import { getLogger } from "./diagnostics.js";
import { releaseSyncLatchForAuthRetry } from "./sync-operation.js";
import { refreshSyncCommandContextsAndStatusBar } from "./sync-context.js";

export const APP_SESSION_SECRET = "cursorSync.appSession";
export const APP_SESSION_EXPIRED_STATE_KEY = "cursorSync.appSession.expired";
const SECRET_STORAGE_TIMEOUT_MS = 2000;
const LOGOUT_SECRET_STORAGE_TIMEOUT_MS = 10_000;
export const PENDING_SECRET_CLEAR_KEY = "cursorSync.appSession.pendingSecretClear";
export const PENDING_SECRET_CLEAR_TOKEN_KEY =
  "cursorSync.appSession.pendingSecretClearExpectedToken";

function sessionTokenFingerprint(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

class SecretStorageTimeoutError extends Error {
  constructor() {
    super("SecretStorage operation timed out");
    this.name = "SecretStorageTimeoutError";
  }
}

async function withSecretStorageTimeout<T>(
  operation: Thenable<T>,
  timeoutMs = SECRET_STORAGE_TIMEOUT_MS
): Promise<T> {
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve(operation),
      new Promise<T>((_, reject) => {
        timeoutHandle = setTimeout(
          () => reject(new SecretStorageTimeoutError()),
          timeoutMs
        );
      }),
    ]);
  } finally {
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
    }
  }
}

function logAppSessionLoginSucceeded(): void {
  const logger = getLogger();
  logger.appendLine(`[${new Date().toISOString()}] App session login succeeded`);
}

function retainInMemoryAppSession(token: string, detail: string): void {
  const logger = getLogger();
  inMemoryAppSession = token;
  logger.appendLine(
    `[${new Date().toISOString()}] App session SecretStorage store did not complete (${detail}); session kept in extension memory for this window only and will not survive restart`
  );
  vscode.window.showInformationMessage(
    "Logged in for this window only. The session will not persist after reload."
  );
}

let inMemoryAppSession: string | undefined;
let pendingAuthCallbackUri: vscode.Uri | undefined;
let appAuthActivateReady = false;
const consumedAuthCodes = new Set<string>();
const consumedAuthStateNonces = new Set<string>();
let inFlightAuthCode: string | undefined;

export const AUTH_STATE_TTL_MS = 10 * 60 * 1000;

export interface PendingAuthHandoff {
  nonce: string;
  expiresAtMs: number;
  redirectUri: string;
}

const PENDING_AUTH_HANDOFF_STATE_KEY = "cursorSync.appAuth.pendingHandoff";

let pendingAuthHandoff: PendingAuthHandoff | undefined;
/** Redirect URI kept after state verify for token exchange retries until login succeeds. */
let pendingAuthRedirectUriForExchange: string | undefined;

export function generateAuthStateNonce(byteLength = 32): string {
  return randomBytes(byteLength).toString("base64url");
}

export function storePendingAuthHandoff(
  redirectUri: string,
  nonce: string,
  nowMs = Date.now(),
  context?: vscode.ExtensionContext
): void {
  pendingAuthRedirectUriForExchange = undefined;
  pendingAuthHandoff = {
    nonce,
    expiresAtMs: nowMs + AUTH_STATE_TTL_MS,
    redirectUri,
  };
  if (context) {
    void context.globalState.update(PENDING_AUTH_HANDOFF_STATE_KEY, pendingAuthHandoff);
  }
}

export function readPersistedAuthHandoff(
  context: vscode.ExtensionContext,
  nowMs = Date.now()
): PendingAuthHandoff | undefined {
  const fromMemory = pendingAuthHandoff;
  if (fromMemory && nowMs <= fromMemory.expiresAtMs) {
    return fromMemory;
  }
  const fromDisk = context.globalState.get<PendingAuthHandoff>(PENDING_AUTH_HANDOFF_STATE_KEY);
  if (!fromDisk || nowMs > fromDisk.expiresAtMs) {
    return undefined;
  }
  return fromDisk;
}

export async function clearPersistedAuthHandoff(
  context: vscode.ExtensionContext
): Promise<void> {
  pendingAuthHandoff = undefined;
  await context.globalState.update(PENDING_AUTH_HANDOFF_STATE_KEY, undefined);
}

async function clearPersistedAuthHandoffIfNonce(
  context: vscode.ExtensionContext,
  nonce: string
): Promise<void> {
  const trimmed = nonce.trim();
  if (pendingAuthHandoff?.nonce === trimmed) {
    pendingAuthHandoff = undefined;
  }
  const onDisk = context.globalState.get<PendingAuthHandoff>(PENDING_AUTH_HANDOFF_STATE_KEY);
  if (onDisk?.nonce === trimmed) {
    await context.globalState.update(PENDING_AUTH_HANDOFF_STATE_KEY, undefined);
  }
}

export async function resolveAuthRedirectUriForCodeExchange(
  context: vscode.ExtensionContext
): Promise<string> {
  const handoff = readPersistedAuthHandoff(context);
  if (handoff) {
    return handoff.redirectUri;
  }
  if (pendingAuthRedirectUriForExchange) {
    return pendingAuthRedirectUriForExchange;
  }
  return buildAuthRedirectUri(context);
}

export type AuthStateVerificationResult =
  | { ok: true; redirectUri: string }
  | { ok: false; message: string };

export function verifyAuthHandoff(
  receivedState: string | undefined,
  nowMs = Date.now()
): AuthStateVerificationResult {
  const pending = pendingAuthHandoff;

  if (pending && consumedAuthStateNonces.has(pending.nonce)) {
    return { ok: false, message: "No login in progress. Start sign-in again." };
  }

  if (!receivedState || receivedState.trim().length === 0) {
    return { ok: false, message: "Login callback did not include state." };
  }

  if (!pending) {
    return { ok: false, message: "No login in progress. Start sign-in again." };
  }

  if (nowMs > pending.expiresAtMs) {
    pendingAuthHandoff = undefined;
    return { ok: false, message: "Login state expired. Start sign-in again." };
  }

  if (receivedState.trim() !== pending.nonce) {
    return { ok: false, message: "Login state did not match. Start sign-in again." };
  }

  return { ok: true, redirectUri: pending.redirectUri };
}

/** Consumes handoff for token exchange; call only after a matching state and auth code are present. */
export function consumeAuthHandoffForExchange(expectedNonce: string): boolean {
  const nonce = expectedNonce.trim();
  if (consumedAuthStateNonces.has(nonce)) {
    return false;
  }
  const pending = pendingAuthHandoff;
  if (!pending || pending.nonce !== nonce) {
    return false;
  }
  consumedAuthStateNonces.add(nonce);
  pendingAuthHandoff = undefined;
  return true;
}

/** @deprecated Prefer verifyAuthHandoff plus consumeAuthHandoffForExchange when a code is present. */
export function verifyAndConsumeAuthHandoff(
  receivedState: string | undefined,
  nowMs = Date.now()
): AuthStateVerificationResult {
  const result = verifyAuthHandoff(receivedState, nowMs);
  if (!result.ok || !receivedState) {
    return result;
  }
  if (!consumeAuthHandoffForExchange(receivedState)) {
    return { ok: false, message: "No login in progress. Start sign-in again." };
  }
  return result;
}

export function buildSignInUrl(
  websiteBase: string,
  redirectUri: string,
  state: string
): string {
  const base = websiteBase.replace(/\/+$/, "");
  const params = new URLSearchParams({
    redirect_uri: redirectUri,
    state,
  });
  return `${base}/sign-in?${params.toString()}`;
}

export function extractAuthCodeFromUri(uri: vscode.Uri): string | undefined {
  const params = new URLSearchParams(uri.query);
  const code = params.get("code");
  return code && code.trim().length > 0 ? code.trim() : undefined;
}

export function extractAuthStateFromUri(uri: vscode.Uri): string | undefined {
  const params = new URLSearchParams(uri.query);
  const state = params.get("state");
  return state && state.trim().length > 0 ? state.trim() : undefined;
}

export function extractAuthTokenFromUri(uri: vscode.Uri): string | undefined {
  const params = new URLSearchParams(uri.query);
  const token = params.get("token");
  return token && token.trim().length > 0 ? token.trim() : undefined;
}

export function isAllowedOAuthRedirectScheme(scheme: string): boolean {
  const normalized = scheme.toLowerCase();
  return normalized === "cursor" || normalized === "vscode";
}

export function normalizeAuthCallbackPath(path: string): string {
  const withLeadingSlash = path.startsWith("/") ? path : `/${path}`;
  const trimmed = withLeadingSlash.replace(/\/+$/, "");
  return trimmed.length === 0 || trimmed === "/" ? "/auth" : trimmed;
}

export function isAuthCallbackUri(uri: vscode.Uri, extensionId: string): boolean {
  if (!isAllowedOAuthRedirectScheme(uri.scheme)) {
    return false;
  }
  return (
    uri.authority.toLowerCase() === extensionId.toLowerCase() &&
    normalizeAuthCallbackPath(uri.path) === "/auth"
  );
}

function unwrapQuotedUriString(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

export function parseAuthCallbackUriFromString(
  value: string,
  extensionId: string
): vscode.Uri | undefined {
  try {
    const uri = vscode.Uri.parse(unwrapQuotedUriString(value));
    if (!isAllowedOAuthRedirectScheme(uri.scheme)) {
      return undefined;
    }
    if (!isAuthCallbackUri(uri, extensionId)) {
      return undefined;
    }
    if (extractAuthTokenFromUri(uri)) {
      return undefined;
    }
    if (!extractAuthCodeFromUri(uri)) {
      return undefined;
    }
    return uri;
  } catch {
    return undefined;
  }
}

export function findAuthCallbackUriInArgv(
  argv: readonly string[],
  extensionId: string
): vscode.Uri | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) {
      continue;
    }
    const token = unwrapQuotedUriString(arg);
    if (token === "--open-url" && i + 1 < argv.length) {
      const next = argv[i + 1];
      if (next) {
        const uri = parseAuthCallbackUriFromString(next, extensionId);
        if (uri) {
          return uri;
        }
      }
    }
    if (token.startsWith("--open-url=")) {
      const uri = parseAuthCallbackUriFromString(
        token.slice("--open-url=".length),
        extensionId
      );
      if (uri) {
        return uri;
      }
    }
    const uri = parseAuthCallbackUriFromString(token, extensionId);
    if (uri) {
      return uri;
    }
  }
  return undefined;
}

export function formatAuthCallbackUri(uriScheme: string, extensionId: string): string {
  const scheme = uriScheme.trim().toLowerCase();
  return `${scheme}://${extensionId}/auth`;
}

export function formatOAuthRedirectUri(uri: vscode.Uri, extensionId: string): string {
  let normalized = uri;
  if (uri.query) {
    const params = new URLSearchParams(uri.query);
    if (params.has("windowId")) {
      params.delete("windowId");
      const query = params.toString();
      normalized = uri.with({ query });
    }
  }
  if (
    isAllowedOAuthRedirectScheme(normalized.scheme) &&
    normalized.authority.toLowerCase() === extensionId.toLowerCase()
  ) {
    normalized = normalized.with({
      authority: extensionId,
      path: normalizeAuthCallbackPath(normalized.path),
    });
  }
  return normalized.toString();
}

export async function buildAuthRedirectUri(
  context: vscode.ExtensionContext
): Promise<string> {
  const callback = formatAuthCallbackUri(vscode.env.uriScheme, context.extension.id);
  const callbackUri = vscode.Uri.parse(callback);
  try {
    const externalUri = await vscode.env.asExternalUri(callbackUri);
    return formatOAuthRedirectUri(externalUri, context.extension.id);
  } catch {
    return callback;
  }
}

export async function exchangeCodeForSessionToken(
  apiBase: string,
  code: string,
  redirectUri?: string
): Promise<string> {
  const base = apiBase.replace(/\/$/, "");
  const body: { code: string; redirect_uri?: string } = { code };
  if (redirectUri && redirectUri.trim().length > 0) {
    body.redirect_uri = redirectUri;
  }
  let response: Response;
  try {
    response = await appApiFetch(`${base}/auth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (err) {
    if (err instanceof InvalidAppApiUrlError || err instanceof UntrustedAppApiOriginError) {
      throw err;
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Could not reach Cursor Sync API at ${base} (${detail}). Check your network and Cursor Sync: Developer environment / API URL settings.`
    );
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    if (response.status === 404) {
      throw new Error(
        `Cursor Sync API not found at ${base}/auth/token (HTTP 404). Check Developer environment and API URL settings.`
      );
    }
    throw new Error(
      `Token exchange failed (${response.status})${text ? `: ${text}` : ""}`
    );
  }
  const data = (await response.json()) as { token?: string };
  if (!data.token || typeof data.token !== "string") {
    throw new Error("Token exchange response missing token");
  }
  return data.token;
}

export async function getAppSession(
  context: vscode.ExtensionContext
): Promise<string | undefined> {
  if (context.globalState?.get<boolean>(PENDING_SECRET_CLEAR_KEY)) {
    return inMemoryAppSession;
  }
  try {
    const secret = await withSecretStorageTimeout(
      context.secrets.get(APP_SESSION_SECRET)
    );
    if (secret) {
      return secret;
    }
  } catch {}
  return inMemoryAppSession;
}

export function isAppSessionExpired(context: vscode.ExtensionContext): boolean {
  return context.globalState.get<boolean>(APP_SESSION_EXPIRED_STATE_KEY) === true;
}

export async function markAppSessionExpired(
  context: vscode.ExtensionContext
): Promise<void> {
  if (context?.globalState?.update) {
    await context.globalState.update(APP_SESSION_EXPIRED_STATE_KEY, true);
  }
  await clearAppSession(context);
  const { refreshSidebar } = await import("./sidebar/index.js");
  const { refreshSyncStatusBar } = await import("./sync-status-bar.js");
  refreshSidebar();
  await refreshSyncStatusBar(context);
}

export async function clearAppSessionExpiredMark(
  context: vscode.ExtensionContext
): Promise<void> {
  if (context?.globalState?.update) {
    await context.globalState.update(APP_SESSION_EXPIRED_STATE_KEY, undefined);
  }
}

export async function setAppSession(
  context: vscode.ExtensionContext,
  token: string
): Promise<void> {
  await clearAppSessionExpiredMark(context);
  const logger = getLogger();
  logger.appendLine(
    `[${new Date().toISOString()}] App session: storing to SecretStorage (${APP_SESSION_SECRET})...`
  );
  try {
    await withSecretStorageTimeout(context.secrets.store(APP_SESSION_SECRET, token));
    logger.appendLine(
      `[${new Date().toISOString()}] App session: SecretStorage store completed`
    );
  } catch (err) {
    const detail =
      err instanceof SecretStorageTimeoutError
        ? "timed out waiting for SecretStorage (keyring prompt may be open)"
        : err instanceof Error
          ? err.message
          : String(err);
    retainInMemoryAppSession(token, detail);
    return;
  }
  inMemoryAppSession = undefined;
  try {
    await clearPendingSecretClearMark(context);
  } catch (markErr) {
    logger.appendLine(
      `[${new Date().toISOString()}] App session: cleared token but pending logout mark failed: ${
        markErr instanceof Error ? markErr.message : String(markErr)
      }`
    );
  }
}

async function notifyAppSessionCleared(
  context: vscode.ExtensionContext
): Promise<void> {
  const { onAppSessionCleared } = await import("./e2e/gate.js");
  onAppSessionCleared(context);
  void refreshSyncCommandContextsAndStatusBar(context);
}

export async function clearAppSession(
  context: vscode.ExtensionContext
): Promise<boolean> {
  try {
    const stored = await withSecretStorageTimeout(
      context.secrets.get(APP_SESSION_SECRET)
    );
    if (stored) {
      await withSecretStorageTimeout(context.secrets.delete(APP_SESSION_SECRET));
      const stillStored = await withSecretStorageTimeout(
        context.secrets.get(APP_SESSION_SECRET)
      );
      if (stillStored) {
        return false;
      }
    }
    inMemoryAppSession = undefined;
    await notifyAppSessionCleared(context);
    return true;
  } catch {
    return false;
  }
}

/** Logout path: bounded wait; on timeout clear local session and retry delete on next activation. */
export async function clearAppSessionForLogout(
  context: vscode.ExtensionContext
): Promise<boolean> {
  try {
    const stored = await withSecretStorageTimeout(
      context.secrets.get(APP_SESSION_SECRET),
      LOGOUT_SECRET_STORAGE_TIMEOUT_MS
    );
    if (stored) {
      try {
        await withSecretStorageTimeout(
          context.secrets.delete(APP_SESSION_SECRET),
          LOGOUT_SECRET_STORAGE_TIMEOUT_MS
        );
      } catch (err) {
        if (err instanceof SecretStorageTimeoutError) {
          inMemoryAppSession = undefined;
          await context.globalState.update(PENDING_SECRET_CLEAR_KEY, true);
          await context.globalState.update(
            PENDING_SECRET_CLEAR_TOKEN_KEY,
            sessionTokenFingerprint(stored)
          );
          vscode.window.showWarningMessage(
            "Cursor Sync cleared your session locally, but secure storage is still busy. It will retry clearing the saved login on the next start."
          );
          await notifyAppSessionCleared(context);
          return true;
        }
        throw err;
      }
      const stillStored = await withSecretStorageTimeout(
        context.secrets.get(APP_SESSION_SECRET),
        LOGOUT_SECRET_STORAGE_TIMEOUT_MS
      );
      if (stillStored) {
        return false;
      }
    }
    inMemoryAppSession = undefined;
    await context.globalState.update(PENDING_SECRET_CLEAR_KEY, undefined);
    await context.globalState.update(PENDING_SECRET_CLEAR_TOKEN_KEY, undefined);
    await notifyAppSessionCleared(context);
    return true;
  } catch {
    return false;
  }
}

async function clearPendingSecretClearMark(
  context: vscode.ExtensionContext
): Promise<void> {
  if (!context.globalState?.update) {
    return;
  }
  await context.globalState.update(PENDING_SECRET_CLEAR_KEY, undefined);
  await context.globalState.update(PENDING_SECRET_CLEAR_TOKEN_KEY, undefined);
}

async function pendingSecretRetryShouldAbort(
  context: vscode.ExtensionContext,
  expectedToken: string | undefined
): Promise<boolean> {
  if (!context.globalState.get<boolean>(PENDING_SECRET_CLEAR_KEY)) {
    return true;
  }
  if (!expectedToken) {
    return false;
  }
  try {
    const current = await withSecretStorageTimeout(
      context.secrets.get(APP_SESSION_SECRET)
    );
    if (current && sessionTokenFingerprint(current) !== expectedToken) {
      await clearPendingSecretClearMark(context);
      return true;
    }
  } catch {
    return true;
  }
  return false;
}

export async function retryPendingSecretClearOnActivate(
  context: vscode.ExtensionContext
): Promise<void> {
  if (!context.globalState.get<boolean>(PENDING_SECRET_CLEAR_KEY)) {
    return;
  }
  const expectedToken = context.globalState.get<string>(PENDING_SECRET_CLEAR_TOKEN_KEY);
  if (await pendingSecretRetryShouldAbort(context, expectedToken)) {
    return;
  }
  if (await pendingSecretRetryShouldAbort(context, expectedToken)) {
    return;
  }
  const cleared = await clearAppSession(context);
  if (cleared && context.globalState.get<boolean>(PENDING_SECRET_CLEAR_KEY)) {
    await clearPendingSecretClearMark(context);
  }
}

async function completeLoginWithCode(
  context: vscode.ExtensionContext,
  code: string,
  redirectUri?: string
): Promise<boolean> {
  if (consumedAuthCodes.has(code)) {
    return true;
  }
  if (inFlightAuthCode === code) {
    return false;
  }

  const logger = getLogger();
  inFlightAuthCode = code;
  try {
    const token = await exchangeCodeForSessionToken(getAppApiUrl(), code, redirectUri);
    consumedAuthCodes.add(code);
    await setAppSession(context, token);
    const { bumpSessionEpoch } = await import("./app-session-coordination.js");
    bumpSessionEpoch();
    if (context.globalState?.update) {
      await context.globalState.update(
        "cursorSync.appSession.userEmail",
        resolveAppSessionEmail(token)
      );
      await context.globalState.update(APP_SESSION_EXPIRED_STATE_KEY, false);
      await context.globalState.update(
        "cursorSync.appSession.loginApiBaseOverride",
        getAppApiUrl()
      );
    }
    pendingAuthRedirectUriForExchange = undefined;
    await clearPersistedAuthHandoff(context);
    logAppSessionLoginSucceeded();
    const { refreshSidebar } = await import("./sidebar/index.js");
    refreshSidebar();
    void refreshSyncCommandContextsAndStatusBar(context);
    const { ensureE2eGateAfterLogin } = await import("./e2e/commands.js");
    const loginUi = await ensureE2eGateAfterLogin(context);
    if (loginUi !== "deferred_keys") {
      vscode.window.showInformationMessage("Logged in to Cursor Sync.");
    }
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.appendLine(`[${new Date().toISOString()}] App session login failed: ${message}`);
    logger.show();
    vscode.window.showErrorMessage(`Login failed: ${message}`);
    return false;
  } finally {
    if (inFlightAuthCode === code) {
      inFlightAuthCode = undefined;
    }
  }
}

function hydratePendingAuthHandoffFromContext(
  context: vscode.ExtensionContext
): void {
  if (pendingAuthHandoff) {
    return;
  }
  if (!context.globalState?.get) {
    return;
  }
  const persisted = readPersistedAuthHandoff(context);
  if (persisted) {
    pendingAuthHandoff = persisted;
  }
}

async function handleAuthCallbackUri(
  context: vscode.ExtensionContext,
  uri: vscode.Uri
): Promise<void> {
  if (!isAuthCallbackUri(uri, context.extension.id)) {
    return;
  }
  if (extractAuthTokenFromUri(uri)) {
    vscode.window.showErrorMessage(
      "Login callback must not include a token in the URL. Complete sign-in with the one-time code flow."
    );
    return;
  }
  hydratePendingAuthHandoffFromContext(context);
  const receivedState = extractAuthStateFromUri(uri);
  const stateResult = verifyAuthHandoff(receivedState);
  if (!stateResult.ok) {
    if (
      context.globalState &&
      stateResult.message === "Login state expired. Start sign-in again." &&
      receivedState
    ) {
      await clearPersistedAuthHandoffIfNonce(context, receivedState);
    }
    vscode.window.showErrorMessage(stateResult.message);
    return;
  }
  const code = extractAuthCodeFromUri(uri);
  if (!code) {
    vscode.window.showErrorMessage("Login callback did not include a code.");
    return;
  }
  if (!receivedState || !consumeAuthHandoffForExchange(receivedState)) {
    vscode.window.showErrorMessage("No login in progress. Start sign-in again.");
    return;
  }
  pendingAuthRedirectUriForExchange = stateResult.redirectUri;
  if (context.globalState) {
    await clearPersistedAuthHandoff(context);
  }
  await completeLoginWithCode(context, code, stateResult.redirectUri);
}

export function consumePendingAuthCallback(context: vscode.ExtensionContext): void {
  appAuthActivateReady = true;

  const pending = pendingAuthCallbackUri;
  pendingAuthCallbackUri = undefined;
  if (pending) {
    void handleAuthCallbackUri(context, pending);
    return;
  }

  const argvUri = findAuthCallbackUriInArgv(nodeProcessArgv(), context.extension.id);
  if (argvUri) {
    void handleAuthCallbackUri(context, argvUri);
  }
}

export async function executeLoginToCursorSync(
  context: vscode.ExtensionContext
): Promise<void> {
  const logger = getLogger();
  await releaseSyncLatchForAuthRetry(context);
  try {
    const redirectUri = await buildAuthRedirectUri(context);
    const state = generateAuthStateNonce();
    storePendingAuthHandoff(redirectUri, state, Date.now(), context);
    const websiteBase = getAppWebsiteUrl();
    const loginUrl = buildSignInUrl(websiteBase, redirectUri, state);
    if (!isTrustedAppWebsiteUrl(loginUrl)) {
      vscode.window.showErrorMessage(
        "Login URL is not from a trusted Cursor Sync website origin. Check Cursor Sync developer environment settings."
      );
      return;
    }
    logger.appendLine(
      `[${new Date().toISOString()}] App login redirect_uri=${redirectUri}`
    );
    let opened = false;
    try {
      opened = await vscode.env.openExternal(vscode.Uri.parse(loginUrl));
    } catch (openErr) {
      const message = openErr instanceof Error ? openErr.message : String(openErr);
      logger.appendLine(
        `[${new Date().toISOString()}] App login openExternal failed: ${message}`
      );
    }
    if (!opened) {
      try {
        await vscode.env.clipboard.writeText(loginUrl);
      } catch (clipErr) {
        const message = clipErr instanceof Error ? clipErr.message : String(clipErr);
        logger.appendLine(
          `[${new Date().toISOString()}] App login clipboard failed: ${message}`
        );
      }
      const copyAction = "Copy URL";
      void vscode.window
        .showWarningMessage(
          "Could not open the system browser for login. The login URL was copied to your clipboard when possible. Paste the one-time code below.",
          copyAction
        )
        .then((choice) => {
          if (choice === copyAction) {
            void Promise.resolve(vscode.env.clipboard.writeText(loginUrl)).catch(
              () => undefined
            );
          }
        });
    } else {
      logger.appendLine(`[${new Date().toISOString()}] Opened app login URL`);
      void vscode.window.showInformationMessage(
        "Browser opened for Cursor Sync login. Paste the one-time code if Cursor does not receive the callback automatically."
      );
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.appendLine(`[${new Date().toISOString()}] App login start failed: ${message}`);
    vscode.window.showErrorMessage(`Could not start login: ${message}`);
  } finally {
    await executeEnterAppAuthCode(context);
  }
}

export async function executeLogoutAppSession(
  context: vscode.ExtensionContext
): Promise<void> {
  const {
    isLoggingOut,
    getLogoutInProgressPromise,
    setLogoutInProgress,
    setLoggingOut,
    bindLogoutProgress,
    clearLogoutProgress,
    bumpSessionEpoch,
    abortAppConfigsForLogout,
    tryServerLogout,
  } = await import("./app-session-coordination.js");

  const existing = getLogoutInProgressPromise();
  if (isLoggingOut() && existing) {
    vscode.window.showInformationMessage("Logging out…");
    await existing;
    return;
  }

  const session = await getAppSession(context);
  if (!session) {
    return;
  }

  const choice = await vscode.window.showWarningMessage(
    "Log out of Cursor Sync storage? Your local synced files and GitHub Gist settings are not deleted.",
    { modal: true },
    "Log out"
  );
  if (choice !== "Log out") {
    return;
  }

  const sessionToken = session;
  const apiBase = getAppApiUrl();

  const logoutWork = vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: "Logging out",
      cancellable: false,
    },
    async (progress) => {
      setLoggingOut(true);
      bindLogoutProgress(progress);
      progress.report({ message: "Stopping sync…" });
      const { refreshSidebar } = await import("./sidebar/index.js");
      refreshSidebar();

      bumpSessionEpoch();
      await abortAppConfigsForLogout();

      progress.report({ message: "Clearing session…" });
      const { clearAppSessionArtifactsForLogout } = await import("./app-session-state.js");
      const cleared = await clearAppSessionArtifactsForLogout(context);
      if (!cleared) {
        setLoggingOut(false);
        clearLogoutProgress();
        refreshSidebar();
        vscode.window.showErrorMessage(
          "Could not log out: the session could not be removed from secure storage. Try again or reload the window."
        );
        return;
      }

      await tryServerLogout(apiBase, sessionToken);

      const { clearR2CredentialsCache } = await import("./app-r2-storage.js");
      clearR2CredentialsCache();
      setLoggingOut(false);
      clearLogoutProgress();
      refreshSidebar();
      vscode.window.showInformationMessage("Logged out of Cursor Sync storage.");
    }
  );

  const tracked = Promise.resolve(logoutWork);
  setLogoutInProgress(tracked);
  try {
    await tracked;
  } finally {
    setLogoutInProgress(undefined);
    setLoggingOut(false);
    clearLogoutProgress();
  }
}

export async function executeEnterAppAuthCode(
  context: vscode.ExtensionContext
): Promise<void> {
  const code = await vscode.window.showInputBox({
    prompt: "Paste the one-time login code from the browser",
    ignoreFocusOut: true,
    validateInput: (value) => {
      if (!value || value.trim().length === 0) {
        return "Code cannot be empty";
      }
      return undefined;
    },
  });
  if (!code) {
    return;
  }
  const { releaseSyncLatchForAuthRetry } = await import("./sync-operation.js");
  await releaseSyncLatchForAuthRetry(context);
  const redirectUri = await resolveAuthRedirectUriForCodeExchange(context);
  await completeLoginWithCode(context, code.trim(), redirectUri);
}

export function registerAppAuthUriHandler(
  context: vscode.ExtensionContext
): vscode.Disposable {
  return vscode.window.registerUriHandler({
    handleUri(uri: vscode.Uri): vscode.ProviderResult<void> {
      if (!isAuthCallbackUri(uri, context.extension.id)) {
        return;
      }
      if (!appAuthActivateReady) {
        pendingAuthCallbackUri = uri;
        return;
      }
      return handleAuthCallbackUri(context, uri);
    },
  });
}
