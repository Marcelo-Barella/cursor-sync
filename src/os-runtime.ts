import {
  execFile as execFileCallback,
  spawn,
  spawnSync,
  type ExecFileOptions,
} from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { SubprocessCommandNotFoundError } from "./subprocess-errors.js";

const execFilePromisified = promisify(execFileCallback);

export const ALLOWED_SUBPROCESS_COMMANDS: readonly string[] = [
  "python3",
  "python",
  "py",
  "sqlite3",
  "chmod",
];

const ALLOWED_COMMAND_SET = new Set(ALLOWED_SUBPROCESS_COMMANDS);

const SUBPROCESS_ENV_ALLOWLIST: readonly string[] = [
  "PATH",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TMPDIR",
  "TEMP",
  "TMP",
  "SystemRoot",
  "windir",
  "COMSPEC",
  "PATHEXT",
  "SYSTEMDRIVE",
];

const TRANSPORT_CHAT_SUBPROCESS_ENV_ALLOWLIST: readonly string[] = [
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "CURSOR_DOT_DIR",
];

const PYTHON_BASENAME_RE = /^py$|^python$|^python3(\.\d+)*$/i;

const configuredAbsolutePythonPaths = new Set<string>();

export function registerConfiguredAbsolutePythonPath(command: string): void {
  const trimmed = command.trim();
  if (!path.isAbsolute(trimmed)) {
    return;
  }
  configuredAbsolutePythonPaths.add(path.resolve(trimmed));
}

export function clearConfiguredAbsolutePythonPaths(): void {
  configuredAbsolutePythonPaths.clear();
}

function isPythonBasename(basename: string): boolean {
  return PYTHON_BASENAME_RE.test(basename) || basename.toLowerCase() === "python3";
}

const SQLITE3_SAFE_PROBE_TIMEOUT_MS = 5000;
const sqlite3SafeFlagSupportByPath = new Map<string, boolean>();
const loggedSqlite3SafeProbeMessages = new Set<string>();

export function subprocessCommandBasename(command: string): string {
  const normalized = command.replace(/\\/g, "/");
  const base = path.basename(normalized);
  return base.replace(/\.exe$/i, "");
}

export function isAllowedSubprocessBasename(basename: string): boolean {
  const base = subprocessCommandBasename(basename);
  if (ALLOWED_COMMAND_SET.has(base)) {
    return true;
  }
  return PYTHON_BASENAME_RE.test(base);
}

export function assertAllowedSubprocessCommand(command: string): void {
  if (!isAllowedSubprocessBasename(subprocessCommandBasename(command))) {
    throw new Error(
      `Subprocess command not allowlisted: ${command} (allowed: ${ALLOWED_SUBPROCESS_COMMANDS.join(", ")}, python3.N)`
    );
  }
}

export function scrubbedSubprocessEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of SUBPROCESS_ENV_ALLOWLIST) {
    const value = process.env[key];
    if (value !== undefined && value !== "") {
      env[key] = value;
    }
  }
  if (isWin32Platform()) {
    // Piped Python stdio defaults to the ANSI code page on Windows, which corrupts UTF-8 SQL and paths.
    env.PYTHONUTF8 = "1";
  }
  return env;
}

export function transportChatSubprocessEnv(): NodeJS.ProcessEnv {
  const env = scrubbedSubprocessEnv();
  for (const key of TRANSPORT_CHAT_SUBPROCESS_ENV_ALLOWLIST) {
    const value = process.env[key];
    if (value !== undefined && value !== "") {
      env[key] = value;
    }
  }
  return env;
}

function pathEntriesFromEnv(): string[] {
  const env = scrubbedSubprocessEnv();
  const raw = env.PATH ?? env.Path ?? "";
  if (!raw) {
    return [];
  }
  return raw
    .split(path.delimiter)
    .map((p) => expandHomePathEntry(p.trim()))
    .filter((p) => p.length > 0 && path.isAbsolute(p));
}

function expandHomePathEntry(entry: string): string {
  if (entry === "~") {
    return resolveEffectiveUserHome();
  }
  if (entry.startsWith("~/") || entry.startsWith("~\\")) {
    return path.join(resolveEffectiveUserHome(), entry.slice(2));
  }
  return entry;
}

function isRunnableFile(candidate: string): boolean {
  try {
    if (!fs.statSync(candidate).isFile()) {
      return false;
    }
    if (process.platform !== "win32") {
      fs.accessSync(candidate, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function looksRelativeCommand(command: string): boolean {
  const normalized = command.replace(/\\/g, "/");
  if (normalized.startsWith("./") || normalized.startsWith("../")) {
    return true;
  }
  if (!path.isAbsolute(command) && (normalized.includes("/") || normalized.includes("\\"))) {
    return true;
  }
  return false;
}

function resolveOnPath(basename: string, pathDirs: string[]): string | undefined {
  // .cmd/.bat shims cannot be spawned with shell: false, so they must not shadow a real executable.
  const extensions = process.platform === "win32" ? [".exe", ".com"] : [""];
  for (const dir of pathDirs) {
    for (const ext of extensions) {
      const candidate = path.join(dir, basename + ext);
      if (isRunnableFile(candidate)) {
        return path.resolve(candidate);
      }
    }
  }
  return undefined;
}

export function resolveSubprocessCommand(command: string): string {
  assertAllowedSubprocessCommand(command);
  const trimmed = command.trim();
  if (looksRelativeCommand(trimmed)) {
    throw new Error(`Subprocess command must not be a relative path: ${command}`);
  }
  if (path.isAbsolute(trimmed)) {
    const resolved = path.resolve(trimmed);
    if (!fs.existsSync(resolved)) {
      throw new SubprocessCommandNotFoundError(command);
    }
    const base = subprocessCommandBasename(resolved);
    if (!isAllowedSubprocessBasename(base)) {
      throw new Error(`Subprocess command not allowlisted: ${command}`);
    }
    if (isPythonBasename(base)) {
      if (!configuredAbsolutePythonPaths.has(resolved)) {
        throw new Error(
          `Absolute Python path not allowed (set cursorSync.chatImport.pythonPath on this machine): ${command}`
        );
      }
    } else {
      throw new Error(`Absolute subprocess command not allowed: ${command}`);
    }
    return resolved;
  }
  const base = subprocessCommandBasename(trimmed);
  const resolved = resolveOnPath(base, pathEntriesFromEnv());
  if (!resolved) {
    throw new SubprocessCommandNotFoundError(command);
  }
  return resolved;
}

function validateSubprocessCwd(cwd: string | URL | undefined): string | undefined {
  if (cwd === undefined) {
    return undefined;
  }
  if (typeof cwd !== "string") {
    throw new Error("Subprocess cwd must be a string path");
  }
  if (!path.isAbsolute(cwd)) {
    throw new Error(`Subprocess cwd must be absolute: ${cwd}`);
  }
  const normalized = path.resolve(cwd);
  if (normalized.split(/[/\\]/).includes("..")) {
    throw new Error(`Subprocess cwd must not contain .. segments: ${cwd}`);
  }
  return normalized;
}

type SafeExecFileOptions = Pick<
  ExecFileOptions,
  "cwd" | "maxBuffer" | "timeout" | "encoding"
> & {
  input?: string | Buffer;
};

function safeExecOptions(options?: SafeExecFileOptions): ExecFileOptions {
  return {
    cwd: validateSubprocessCwd(options?.cwd),
    maxBuffer: options?.maxBuffer,
    timeout: options?.timeout,
    encoding: options?.encoding,
    shell: false,
    env: scrubbedSubprocessEnv(),
  };
}

export async function execFileWithStdinAsync(
  file: string,
  args: readonly string[],
  stdin: string | Buffer,
  options?: SafeExecFileOptions
): Promise<{ stdout: string; stderr: string }> {
  const resolved = resolveSubprocessCommand(file);
  const safe = safeExecOptions(options);
  return await new Promise((resolve, reject) => {
    const proc = spawn(resolved, args, {
      cwd: safe.cwd,
      env: safe.env,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdoutAcc = "";
    let stderrAcc = "";
    proc.stdout?.setEncoding("utf8");
    proc.stderr?.setEncoding("utf8");
    proc.stdout?.on("data", (c) => {
      stdoutAcc += String(c);
    });
    proc.stderr?.on("data", (c) => {
      stderrAcc += String(c);
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) {
        resolve({ stdout: stdoutAcc, stderr: stderrAcc });
      } else {
        reject(
          Object.assign(new Error(`Command failed with exit code ${code ?? 1}`), {
            code,
            stdout: stdoutAcc,
            stderr: stderrAcc,
          })
        );
      }
    });
    proc.stdin?.write(stdin);
    proc.stdin?.end();
  });
}

export function subprocessExecFileOptionsForTest(
  options?: SafeExecFileOptions & { shell?: boolean; env?: NodeJS.ProcessEnv }
): ExecFileOptions {
  return safeExecOptions(options);
}

export function systemTmpDir(): string {
  return os.tmpdir();
}

export function deviceIdentitySalt(): string {
  return `${os.hostname()}:${os.userInfo().username}`;
}

export function nodePlatform(): NodeJS.Platform {
  return process.platform;
}

export function resolveEffectiveUserHome(
  platform: NodeJS.Platform = nodePlatform()
): string {
  if (platform === "win32") {
    const profile = process.env["USERPROFILE"]?.trim();
    if (profile) {
      return profile;
    }
  } else {
    const home = process.env["HOME"]?.trim();
    if (home) {
      return home;
    }
  }
  return os.homedir();
}

export function isWin32Platform(): boolean {
  return nodePlatform() === "win32";
}

/** Compares resolved paths; case-insensitive on Windows, where VS Code lowercases drive letters. */
export function isSameFsPath(a: string, b: string): boolean {
  const left = path.resolve(a);
  const right = path.resolve(b);
  return isWin32Platform() ? left.toLowerCase() === right.toLowerCase() : left === right;
}

/** `py` honors script shebangs unless a version is given, so always pin it to Python 3. */
export function pythonLauncherArgs(command: string): string[] {
  return subprocessCommandBasename(command).toLowerCase() === "py" ? ["-3"] : [];
}

export function pythonVersionOutputIndicatesPython3(stdout: string, stderr: string): boolean {
  return /^Python 3\./m.test(`${stdout}${stderr}`);
}

export function pythonCommandCandidates(): string[] {
  return isWin32Platform() ? ["python3", "py", "python"] : ["python3", "python"];
}

let win32DefaultPython: string | undefined;
let selectedPythonCommand: string | undefined;

export function registerSelectedPythonCommand(command: string): void {
  selectedPythonCommand = command.trim();
}

export function clearSelectedPythonCommand(): void {
  selectedPythonCommand = undefined;
}

function defaultPythonCommand(): string {
  if (selectedPythonCommand) {
    return selectedPythonCommand;
  }
  if (!isWin32Platform()) {
    return "python3";
  }
  if (win32DefaultPython) {
    return win32DefaultPython;
  }
  for (const candidate of pythonCommandCandidates()) {
    try {
      const res = spawnSync(
        resolveSubprocessCommand(candidate),
        [...pythonLauncherArgs(candidate), "--version"],
        { env: scrubbedSubprocessEnv(), encoding: "utf-8", shell: false, timeout: 5000 }
      );
      if (
        res.status === 0 &&
        pythonVersionOutputIndicatesPython3(String(res.stdout), String(res.stderr))
      ) {
        win32DefaultPython = candidate;
        return candidate;
      }
    } catch {
      continue;
    }
  }
  return "python3";
}

export function nodeProcessPid(): number {
  return process.pid;
}

export function nodeProcessArgv(): string[] {
  return process.argv;
}

export function nodeProcessCwd(): string {
  return process.cwd();
}

export interface SpawnPython3Options {
  args: string[];
  cwd?: string;
  log?: (line: string) => void;
  command?: string;
  env?: NodeJS.ProcessEnv;
}

export async function execFileAsync(
  file: string,
  args: readonly string[],
  options?: SafeExecFileOptions
): Promise<{ stdout: string; stderr: string }> {
  const resolved = resolveSubprocessCommand(file);
  const result = await execFilePromisified(resolved, args, safeExecOptions(options));
  return { stdout: String(result.stdout), stderr: String(result.stderr) };
}

export function spawnSyncCapture(
  command: string,
  args: readonly string[],
  options?: { cwd?: string; encoding?: BufferEncoding }
): { status: number | null; stdout: string; stderr: string } {
  const resolved = resolveSubprocessCommand(command);
  const finalArgs =
    subprocessCommandBasename(command) === "sqlite3"
      ? sqlite3CliArgs(args)
      : [...args];
  const res = spawnSync(resolved, finalArgs, {
    cwd: validateSubprocessCwd(options?.cwd),
    encoding: options?.encoding ?? "utf-8",
    env: scrubbedSubprocessEnv(),
    shell: false,
  });
  return {
    status: res.status,
    stdout: String(res.stdout ?? ""),
    stderr: String(res.stderr ?? ""),
  };
}

export async function spawnPython3Capture(
  options: SpawnPython3Options
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const command = options.command ?? defaultPythonCommand();
  const resolved = resolveSubprocessCommand(command);
  const { cwd, log } = options;
  const args = [...pythonLauncherArgs(command), ...options.args];
  return await new Promise((resolve, reject) => {
    const proc = spawn(resolved, args, {
      cwd: validateSubprocessCwd(cwd),
      env: options.env ?? scrubbedSubprocessEnv(),
      shell: false,
    });
    let stdoutAcc = "";
    let stderrAcc = "";
    proc.stdout?.on("data", (chunk: Buffer | string) => {
      stdoutAcc += String(chunk);
    });
    proc.stderr?.on("data", (chunk: Buffer | string) => {
      stderrAcc += String(chunk);
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      for (const line of stderrAcc.trim().split("\n")) {
        if (line.trim()) {
          log?.(line);
        }
      }
      for (const line of stdoutAcc.trim().split("\n")) {
        if (line.trim()) {
          log?.(line);
        }
      }
      resolve({ exitCode: code ?? 1, stdout: stdoutAcc, stderr: stderrAcc });
    });
  });
}

function logSqlite3SafeProbe(message: string): void {
  if (loggedSqlite3SafeProbeMessages.has(message)) {
    return;
  }
  loggedSqlite3SafeProbeMessages.add(message);
  void Promise.all([import("./diagnostics.js"), import("./python-output-redaction.js")])
    .then(([{ getLogger }, { redactPythonOutput }]) => {
      getLogger().appendLine(`[${new Date().toISOString()}] ${redactPythonOutput(message)}`);
    })
    .catch(() => {
      /* extension not activated */
    });
}

function firstOutputLine(text: string | undefined): string {
  return (text ?? "").trim().split(/\r?\n/)[0]?.slice(0, 200) ?? "";
}

function sqlite3SupportsSafeFlag(): boolean {
  let resolved: string;
  try {
    resolved = resolveSubprocessCommand("sqlite3");
  } catch (err) {
    const reason = err instanceof SubprocessCommandNotFoundError ? "not found on PATH" : "not usable";
    logSqlite3SafeProbe(`sqlite3 CLI ${reason}; using Python sqlite3 fallback`);
    return false;
  }
  const cached = sqlite3SafeFlagSupportByPath.get(resolved);
  if (cached !== undefined) {
    return cached;
  }
  const res = spawnSync(resolved, ["-safe", "-version"], {
    env: scrubbedSubprocessEnv(),
    encoding: "utf-8",
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: SQLITE3_SAFE_PROBE_TIMEOUT_MS,
    windowsHide: true,
  });
  if (res.error || res.signal) {
    const errorCode = (res.error as NodeJS.ErrnoException | undefined)?.code ?? res.signal ?? "unknown";
    logSqlite3SafeProbe(
      `sqlite3 -safe probe could not run ${resolved} (${errorCode}); using Python sqlite3 fallback for now`
    );
    return false;
  }
  const supported = res.status === 0;
  sqlite3SafeFlagSupportByPath.set(resolved, supported);
  if (supported) {
    logSqlite3SafeProbe(`sqlite3 CLI ${resolved} supports -safe (${firstOutputLine(res.stdout)})`);
  } else {
    logSqlite3SafeProbe(
      `sqlite3 CLI ${resolved} does not support -safe (exit ${res.status}: ${firstOutputLine(res.stderr)}); using fallback without -safe (documented residual risk)`
    );
  }
  return supported;
}

export function sqlite3CliSupportsSafeFlag(): boolean {
  return sqlite3SupportsSafeFlag();
}

export function resetSqlite3CliSafeFlagCacheForTests(): void {
  sqlite3SafeFlagSupportByPath.clear();
  loggedSqlite3SafeProbeMessages.clear();
}

export function sqlite3CliArgs(userArgs: readonly string[]): string[] {
  if (sqlite3SupportsSafeFlag()) {
    return ["-safe", ...userArgs];
  }
  return [...userArgs];
}

export function isSqlite3SafeModeCliError(error: unknown): boolean {
  const msg =
    error && typeof error === "object" && "message" in error
      ? String((error as { message?: unknown }).message)
      : String(error);
  return /safe mode/i.test(msg);
}
