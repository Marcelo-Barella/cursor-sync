import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import {
  nodeProcessCwd,
  spawnPython3Capture,
  transportChatSubprocessEnv,
} from "./os-runtime.js";
import { resolveExtensionSyncRoots } from "./sync-roots.js";
import { getLogger } from "./diagnostics.js";
import { readExtensionVersion } from "./sync-debug.js";
import {
  createBoundedRedactedLineLog,
  redactPythonOutput,
  redactedPythonOutputTail,
} from "./python-output-redaction.js";

export function transportChatPythonEnv(): NodeJS.ProcessEnv {
  return {
    ...transportChatSubprocessEnv(),
    CURSOR_USER_DIR: resolveExtensionSyncRoots().cursorUser,
  };
}

export type TransportChatScriptName =
  | "cursor_chat_io.py"
  | "cursor_composer_bridge.py";

/** User-global override only; workspace/folder settings cannot redirect Python execution. */
export function getUserTransportChatScriptDir(): string | undefined {
  const inspect = vscode.workspace
    .getConfiguration("cursorSync")
    .inspect<string>("chatImport.transportChatScriptDir");
  const dir = inspect?.globalValue?.trim();
  return dir || undefined;
}

function buildTransportChatScriptCandidates(
  scriptName: TransportChatScriptName,
  extensionPath?: string
): string[] {
  const candidates: string[] = [];
  const overrideDir = getUserTransportChatScriptDir();

  if (overrideDir) {
    candidates.push(path.join(overrideDir, scriptName));
  }

  if (extensionPath) {
    candidates.push(
      path.join(extensionPath, "resources", "transport-chat", "scripts", scriptName)
    );
    candidates.push(path.join(extensionPath, "scripts", scriptName));
    candidates.push(path.join(extensionPath, "..", "scripts", scriptName));
  }
  candidates.push(path.join(nodeProcessCwd(), "scripts", scriptName));
  candidates.push(
    path.join(nodeProcessCwd(), "resources", "transport-chat", "scripts", scriptName)
  );

  return candidates;
}

async function resolveScriptFromCandidates(candidates: string[]): Promise<string | null> {
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return path.resolve(candidate);
    } catch {
      continue;
    }
  }
  return null;
}

export async function resolveTransportChatScript(
  scriptName: TransportChatScriptName,
  extensionPath?: string
): Promise<string | null> {
  return resolveScriptFromCandidates(
    buildTransportChatScriptCandidates(scriptName, extensionPath)
  );
}

export async function resolveComposerBridgeScript(
  extensionPath?: string
): Promise<string | null> {
  return resolveTransportChatScript("cursor_composer_bridge.py", extensionPath);
}

const FAILURE_SUMMARY_MAX_LINES = 8;
const FAILURE_SUMMARY_MAX_LINE_CHARS = 300;
const FAILURE_CAUSE_LINE = /^(error|warning):|\[FAIL\]|^[\w.]*(Error|Exception):/i;

export function summarizePythonFailureOutput(stderr: string, stdout: string): string {
  const lines = redactPythonOutput(`${stderr}\n${stdout}`)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const causes = lines.filter((line) => FAILURE_CAUSE_LINE.test(line));
  return (causes.length > 0 ? causes : lines)
    .slice(-FAILURE_SUMMARY_MAX_LINES)
    .map((line) =>
      line.length > FAILURE_SUMMARY_MAX_LINE_CHARS
        ? `${line.slice(0, FAILURE_SUMMARY_MAX_LINE_CHARS)}...`
        : line
    )
    .join("\n");
}

function outputChannelLog(message: string): void {
  getLogger().appendLine(`[${new Date().toISOString()}] ${message}`);
}

export function logTransportChatFailure(
  log: (message: string) => void,
  label: string,
  exitCode: number,
  stderr: string,
  stdout: string
): void {
  const tail = redactedPythonOutputTail(stderr);
  if (tail.totalLines === 0) {
    log(`${label}: exited with code ${exitCode}; stderr was empty`);
    const stdoutCauses = redactedPythonOutputTail(
      stdout
        .split(/\r?\n/)
        .filter((line) => FAILURE_CAUSE_LINE.test(line.trim()))
        .join("\n")
    );
    for (const line of stdoutCauses.lines) {
      log(`${label} stdout| ${line}`);
    }
    return;
  }
  const scope = tail.truncated
    ? `last ${tail.lines.length} of ${tail.totalLines} lines`
    : `${tail.totalLines} lines`;
  log(`${label}: exited with code ${exitCode}; stderr (redacted, ${scope}):`);
  for (const line of tail.lines) {
    log(`${label} stderr| ${line}`);
  }
}

export interface RunPythonDiskImportOptions {
  bundlePath: string;
  workspaceFolder: string;
  /** Remap transcript paths to this ~/.cursor/projects folder name. */
  targetProject?: string;
  stateDbPath?: string;
  dryRun?: boolean;
  syncGlobal?: boolean;
  pinRecent?: boolean;
  extensionPath?: string;
  pythonCommand?: string;
  log?: (message: string) => void;
}

export interface RunPythonDiskImportResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
}

export async function runPythonDiskImport(
  options: RunPythonDiskImportOptions
): Promise<RunPythonDiskImportResult> {
  const log = options.log ?? outputChannelLog;
  const scriptPath = await resolveTransportChatScript(
    "cursor_chat_io.py",
    options.extensionPath
  );
  if (!scriptPath) {
    const stderr =
      "transport-chat script not found (cursor_chat_io.py not in extension resources or fallback paths)";
    logTransportChatFailure(log, "chat_io import", 1, stderr, "");
    return { ok: false, exitCode: 1, stdout: "", stderr };
  }

  const args = [
    scriptPath,
    "import",
    options.bundlePath,
    "--workspace-folder",
    options.workspaceFolder,
  ];
  if (options.targetProject?.trim()) {
    args.push("--target-project", options.targetProject.trim());
  }
  if (options.stateDbPath) {
    args.push("--state-db", options.stateDbPath);
  }
  if (options.dryRun) {
    args.push("--dry-run");
  }
  if (options.syncGlobal === false) {
    args.push("--no-global-state");
  }
  if (options.pinRecent === false) {
    args.push("--no-pin-recent");
  }

  const env = transportChatPythonEnv();
  log(
    redactPythonOutput(
      `chat_io import: extension ${readExtensionVersion()} script ${scriptPath} CURSOR_USER_DIR=${env.CURSOR_USER_DIR}`
    )
  );
  const lineLog = createBoundedRedactedLineLog(log, "chat_io: ");
  const { exitCode, stdout, stderr } = await spawnPython3Capture({
    args,
    command: options.pythonCommand,
    cwd: options.workspaceFolder,
    env,
    log: lineLog.line,
  });
  lineLog.finish();
  if (exitCode !== 0) {
    logTransportChatFailure(log, "chat_io import", exitCode, stderr, stdout);
  }

  return { ok: exitCode === 0, exitCode, stdout, stderr };
}

export interface RunPythonBundleInspectOptions {
  bundlePath: string;
  extensionPath?: string;
  pythonCommand?: string;
  log?: (message: string) => void;
}

export interface RunPythonBundleInspectResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
}

export async function runPythonBundleInspect(
  options: RunPythonBundleInspectOptions
): Promise<RunPythonBundleInspectResult> {
  const log = options.log ?? outputChannelLog;
  const scriptPath = await resolveTransportChatScript(
    "cursor_chat_io.py",
    options.extensionPath
  );
  if (!scriptPath) {
    const stderr =
      "transport-chat script not found (cursor_chat_io.py not in extension resources or fallback paths)";
    logTransportChatFailure(log, "chat_io inspect", 1, stderr, "");
    return { ok: false, exitCode: 1, stdout: "", stderr };
  }

  const args = [scriptPath, "inspect", options.bundlePath];
  const lineLog = createBoundedRedactedLineLog(log, "chat_io inspect: ");
  const { exitCode, stdout, stderr } = await spawnPython3Capture({
    args,
    command: options.pythonCommand,
    env: transportChatPythonEnv(),
    log: lineLog.line,
  });
  lineLog.finish();
  if (exitCode !== 0) {
    logTransportChatFailure(log, "chat_io inspect", exitCode, stderr, stdout);
  }

  return { ok: exitCode === 0, exitCode, stdout, stderr };
}

export interface RunPythonExportDiskKvOptions {
  conversationId: string;
  globalDbPath: string;
  extensionPath?: string;
  pythonCommand?: string;
}

/** Layer 4 export via bundled Python when TS sqlite reads fail on live global state.vscdb. */
export async function runPythonExportDiskKvSnapshot(
  options: RunPythonExportDiskKvOptions
): Promise<import("./chat-disk-kv-export.js").DiskKvSnapshot | null> {
  const scriptPath = await resolveTransportChatScript(
    "cursor_chat_io.py",
    options.extensionPath
  );
  if (!scriptPath) {
    return null;
  }
  const scriptsDir = path.dirname(scriptPath);
  const py = [
    "import json, sys",
    "from pathlib import Path",
    `sys.path.insert(0, ${JSON.stringify(scriptsDir)})`,
    "from cursor_chat_io_bundle import export_disk_kv_snapshot",
    "db = Path(sys.argv[1])",
    "cid = sys.argv[2]",
    "snap = export_disk_kv_snapshot(db, cid)",
    "print(json.dumps(snap) if snap else 'null')",
  ].join(";");
  const { exitCode, stdout, stderr } = await spawnPython3Capture({
    args: ["-c", py, options.globalDbPath, options.conversationId],
    command: options.pythonCommand,
    cwd: scriptsDir,
    env: transportChatPythonEnv(),
  });
  if (exitCode !== 0) {
    logTransportChatFailure(outputChannelLog, "chat_io diskKv export", exitCode, stderr, "");
    return null;
  }
  const trimmed = stdout.trim();
  if (!trimmed || trimmed === "null") {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed) as {
      sourceStateDbPath: string;
      rows: Array<{ key: string; value: string; checksum: string }>;
      rowCount: number;
      toolBubbleCount: number;
    };
    if (!Array.isArray(parsed.rows) || parsed.rows.length === 0) {
      return null;
    }
    return {
      sourceStateDbPath: parsed.sourceStateDbPath,
      rows: parsed.rows,
      rowCount: parsed.rowCount,
      toolBubbleCount: parsed.toolBubbleCount,
    };
  } catch {
    return null;
  }
}
