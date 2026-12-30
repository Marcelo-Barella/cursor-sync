import { nodePlatform } from "./os-runtime.js";
import type * as vscode from "vscode";
import { getActiveExtensionContext } from "./extension-host-context.js";
import { resolveSyncRoots, type SyncRoots } from "./paths.js";
import { resolveEffectiveUserHome } from "./os-runtime.js";

export function resolveExtensionSyncRoots(
  context?: vscode.ExtensionContext
): SyncRoots {
  const ctx = context ?? getActiveExtensionContext();
  return resolveSyncRoots(nodePlatform(), ctx);
}

export function resolveUserHomeDir(_context?: vscode.ExtensionContext): string {
  return resolveEffectiveUserHome(nodePlatform());
}
