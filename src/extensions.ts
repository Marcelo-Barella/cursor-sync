import * as vscode from "vscode";

interface ExtensionEntry {
  id: string;
  version: string;
}

export function generateExtensionsJson(): string {
  const extensions = vscode.extensions.all;
  const entries: ExtensionEntry[] = [];

  for (const ext of extensions) {
    if (ext.id.startsWith("vscode.")) {
      continue;
    }

    const kind = ext.extensionKind;
    if (kind === vscode.ExtensionKind.UI) {
      // ExtensionKind.UI = 1, not builtin
    }

    entries.push({
      id: ext.id,
      version: ext.packageJSON?.version ?? "0.0.0",
    });
  }

  entries.sort((a, b) => a.id.localeCompare(b.id));
  return JSON.stringify(entries, null, 2);
}

export function findMissingExtensions(
  remoteEntries: ExtensionEntry[]
): ExtensionEntry[] {
  const installedIds = new Set(
    vscode.extensions.all
      .filter((ext) => !ext.id.startsWith("vscode."))
      .map((ext) => ext.id.toLowerCase())
  );

  return remoteEntries.filter(
    (entry) => !installedIds.has(entry.id.toLowerCase())
  );
}

export function findExtraExtensions(
  remoteEntries: ExtensionEntry[]
): string[] {
  const remoteIds = new Set(
    remoteEntries.map((entry) => entry.id.toLowerCase())
  );
  return vscode.extensions.all
    .filter((ext) => !ext.id.startsWith("vscode."))
    .map((ext) => ext.id)
    .filter((id) => !remoteIds.has(id.toLowerCase()));
}

const CONCURRENT_INSTALLS = 2;

export function parseSyncedExtensionList(content: string): ExtensionEntry[] | undefined {
  try {
    const parsed: unknown = JSON.parse(content);
    if (!Array.isArray(parsed)) {
      return undefined;
    }
    return parsed.filter(
      (entry): entry is ExtensionEntry =>
        !!entry &&
        typeof entry === "object" &&
        typeof (entry as { id?: unknown }).id === "string" &&
        (entry as { id: string }).id.trim().length > 0
    );
  } catch {
    return undefined;
  }
}

async function installExtensions(
  missing: ExtensionEntry[],
  logger: vscode.OutputChannel
): Promise<void> {
  for (let i = 0; i < missing.length; i += CONCURRENT_INSTALLS) {
    const batch = missing.slice(i, i + CONCURRENT_INSTALLS);
    await Promise.all(
      batch.map(async (entry) => {
        try {
          await vscode.commands.executeCommand(
            "workbench.extensions.installExtension",
            entry.id
          );
          logger.appendLine(
            `[${new Date().toISOString()}] Installed synced extension ${entry.id}`
          );
        } catch (err) {
          logger.appendLine(
            `[${new Date().toISOString()}] Failed to install extension ${entry.id}: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      })
    );
  }
}

export async function applySyncedExtensionList(
  content: string,
  logger: vscode.OutputChannel
): Promise<void> {
  const entries = parseSyncedExtensionList(content);
  if (!entries) {
    logger.appendLine(
      `[${new Date().toISOString()}] Synced extensions.json is not a valid extension list; skipped`
    );
    return;
  }

  const config = vscode.workspace.getConfiguration("cursorSync");
  const autoInstall = config.get<boolean>("syncExtensions.autoInstall") ?? true;
  const autoUninstall = config.get<boolean>("syncExtensions.autoUninstall") ?? false;

  const missing = findMissingExtensions(entries);
  logger.appendLine(
    `[${new Date().toISOString()}] Synced extension list: ${entries.length} listed, ${missing.length} missing locally (autoInstall=${autoInstall})`
  );
  if (autoInstall && missing.length > 0) {
    await installExtensions(missing, logger);
  } else if (!autoInstall && missing.length > 0) {
    const names = missing.map((m) => m.id).join(", ");
    void Promise.resolve(
      vscode.window.showInformationMessage(
        `Extensions present remotely but not installed locally: ${names}`,
        "Install"
      )
    ).then(async (choice) => {
      if (choice === "Install") {
        await installExtensions(missing, logger);
      }
    });
  }

  const extras = findExtraExtensions(entries);
  if (extras.length === 0) {
    return;
  }

  let shouldUninstall = autoUninstall;
  if (!shouldUninstall) {
    const choice = await vscode.window.showWarningMessage(
      `Remove ${extras.length} extension(s) that are not in the synced list?`,
      "Yes",
      "No"
    );
    shouldUninstall = choice === "Yes";
  }

  if (!shouldUninstall) {
    return;
  }

  for (const id of extras) {
    try {
      await vscode.commands.executeCommand(
        "workbench.extensions.uninstallExtension",
        id
      );
    } catch (err) {
      logger.appendLine(
        `[${new Date().toISOString()}] Failed to uninstall extension ${id}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
}
