import type * as vscode from "vscode";
import { appStorageAccountKey } from "./app-session-identity.js";
import { getAppApiUrl } from "./config/urls.js";

const LEGACY_STORAGE_KEY = "appStorage.syncDeclines.v2";
const STORAGE_KEY = "appStorage.syncDeclines.v3";

export interface SyncDeclineEntry {
  pullOverwriteRemoteChecksum?: string;
  keepLocalAgainstRemoteDelete?: boolean;
  keepLocalAtChecksum?: string;
}

type DeclineStore = Record<string, SyncDeclineEntry>;
type AccountDeclineStores = Record<string, DeclineStore>;

async function currentDeclineAccountKey(
  context: vscode.ExtensionContext
): Promise<string | undefined> {
  const { getAppSession } = await import("./app-auth.js");
  const session = await getAppSession(context);
  return session ? appStorageAccountKey(session, getAppApiUrl()) : undefined;
}

async function readAccountStores(
  context: vscode.ExtensionContext,
  accountKey: string
): Promise<AccountDeclineStores> {
  const stores: AccountDeclineStores = {
    ...(context.globalState.get<AccountDeclineStores>(STORAGE_KEY) ?? {}),
  };
  const legacy = context.globalState.get<DeclineStore>(LEGACY_STORAGE_KEY);
  if (legacy === undefined) {
    return stores;
  }
  const { listAppStorageBaselineAccountKeys } = await import("./app-storage-baseline.js");
  const baselineAccounts = await listAppStorageBaselineAccountKeys(context);
  const attributable =
    baselineAccounts.length === 1 && baselineAccounts[0] === accountKey;
  if (attributable && stores[accountKey] === undefined && Object.keys(legacy).length > 0) {
    stores[accountKey] = legacy;
  }
  await context.globalState.update(STORAGE_KEY, stores);
  await context.globalState.update(LEGACY_STORAGE_KEY, undefined);
  return stores;
}

export async function loadSyncDeclineStore(
  context: vscode.ExtensionContext
): Promise<DeclineStore> {
  const accountKey = await currentDeclineAccountKey(context);
  if (!accountKey) {
    return {};
  }
  const stores = await readAccountStores(context, accountKey);
  return { ...(stores[accountKey] ?? {}) };
}

async function writeStore(
  context: vscode.ExtensionContext,
  store: DeclineStore
): Promise<void> {
  const accountKey = await currentDeclineAccountKey(context);
  if (!accountKey) {
    return;
  }
  const stores = await readAccountStores(context, accountKey);
  await context.globalState.update(STORAGE_KEY, { ...stores, [accountKey]: store });
}

function legacyPullOverwriteRemote(entry: SyncDeclineEntry): string | undefined {
  const legacy = (entry as { pullOverwriteChecksum?: string }).pullOverwriteChecksum;
  return entry.pullOverwriteRemoteChecksum ?? legacy;
}

export async function recordDeclinedPullOverwrite(
  context: vscode.ExtensionContext,
  syncKey: string,
  remoteChecksum: string | undefined
): Promise<void> {
  const store = await loadSyncDeclineStore(context);
  store[syncKey] = {
    ...store[syncKey],
    pullOverwriteRemoteChecksum: remoteChecksum ?? "",
  };
  await writeStore(context, store);
}

export async function recordDeclinedLocalDelete(
  context: vscode.ExtensionContext,
  syncKey: string,
  localChecksum: string | undefined
): Promise<void> {
  const store = await loadSyncDeclineStore(context);
  store[syncKey] = {
    ...store[syncKey],
    keepLocalAgainstRemoteDelete: true,
    keepLocalAtChecksum: localChecksum ?? "",
  };
  await writeStore(context, store);
}

export async function clearSyncDeclines(
  context: vscode.ExtensionContext,
  syncKeys: string[]
): Promise<void> {
  if (syncKeys.length === 0) {
    return;
  }
  const store = await loadSyncDeclineStore(context);
  for (const key of syncKeys) {
    delete store[key];
  }
  await writeStore(context, store);
}

export async function clearAllSyncDeclines(
  context: vscode.ExtensionContext
): Promise<void> {
  await writeStore(context, {});
}

export function pullDeclineBlocksRemote(
  entry: SyncDeclineEntry | undefined,
  remoteChecksum: string | undefined
): boolean {
  const declined = entry ? legacyPullOverwriteRemote(entry) : undefined;
  if (declined === undefined) {
    return false;
  }
  return (remoteChecksum ?? "") === declined;
}

export function keepLocalDeclineBlocksDelete(
  entry: SyncDeclineEntry | undefined,
  localChecksum: string | undefined
): boolean {
  if (!entry?.keepLocalAgainstRemoteDelete) {
    return false;
  }
  const at = entry.keepLocalAtChecksum ?? "";
  return (localChecksum ?? "") === at;
}

export async function filterPushKeysRespectingDeclines(
  context: vscode.ExtensionContext,
  keys: string[],
  localChecksums: Record<string, string>,
  trigger: string,
  explicitPush: boolean
): Promise<string[]> {
  const store = await loadSyncDeclineStore(context);
  const out: string[] = [];
  for (const key of keys) {
    const entry = store[key];
    if (!entry) {
      out.push(key);
      continue;
    }
    if (entry.keepLocalAgainstRemoteDelete) {
      const at = entry.keepLocalAtChecksum ?? "";
      const current = localChecksums[key] ?? "";
      if (current !== at) {
        out.push(key);
        continue;
      }
      if (explicitPush && (trigger === "manual" || trigger === "syncNow")) {
        out.push(key);
        continue;
      }
      continue;
    }
    out.push(key);
  }
  return out;
}

export async function pruneResolvedDeclines(
  context: vscode.ExtensionContext,
  localChecksums: Record<string, string>,
  remoteChecksums?: Record<string, string>
): Promise<void> {
  const store = await loadSyncDeclineStore(context);
  let changed = false;
  for (const [key, entry] of Object.entries(store)) {
    if (entry.keepLocalAgainstRemoteDelete) {
      const at = entry.keepLocalAtChecksum ?? "";
      const current = localChecksums[key] ?? "";
      if (current !== at) {
        delete store[key];
        changed = true;
      }
      continue;
    }
    const declinedRemote = legacyPullOverwriteRemote(entry);
    if (declinedRemote !== undefined && remoteChecksums) {
      const curRemote = remoteChecksums[key] ?? "";
      if (curRemote !== declinedRemote) {
        delete store[key];
        changed = true;
      }
    }
  }
  if (changed) {
    await writeStore(context, store);
  }
}
