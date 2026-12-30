import { nodePlatform, resolveEffectiveUserHome } from "./os-runtime.js";

export const PYTHON_OUTPUT_MAX_LINES = 60;
export const PYTHON_OUTPUT_MAX_CHARS = 6000;
export const PYTHON_OUTPUT_MAX_LINE_CHARS = 400;

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]+/g, "[REDACTED_TOKEN]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED_TOKEN]"],
  [
    /\b(password|passphrase|secret|token|api[_-]?key|authorization)(\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi,
    "$1$2[REDACTED]",
  ],
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function homeDirVariants(): string[] {
  const home = resolveEffectiveUserHome(nodePlatform()).trim().replace(/[\\/]+$/, "");
  if (home.length < 2) {
    return [];
  }
  return [...new Set([home, home.replace(/\\/g, "/")])];
}

export function redactPythonOutput(text: string): string {
  let out = text;
  const flags = nodePlatform() === "win32" ? "gi" : "g";
  for (const home of homeDirVariants()) {
    out = out.replace(new RegExp(`${escapeRegExp(home)}(?=$|[\\\\/\\s"':,;)\\]])`, flags), "~");
  }
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export interface BoundedPythonOutput {
  lines: string[];
  totalLines: number;
  truncated: boolean;
}

export function boundPythonOutputTail(text: string): BoundedPythonOutput {
  const all = text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0)
    .map((line) =>
      line.length > PYTHON_OUTPUT_MAX_LINE_CHARS
        ? `${line.slice(0, PYTHON_OUTPUT_MAX_LINE_CHARS)}...`
        : line
    );
  const lines: string[] = [];
  let chars = 0;
  for (let i = all.length - 1; i >= 0 && lines.length < PYTHON_OUTPUT_MAX_LINES; i--) {
    const line = all[i]!;
    if (chars + line.length > PYTHON_OUTPUT_MAX_CHARS) {
      break;
    }
    chars += line.length;
    lines.unshift(line);
  }
  return { lines, totalLines: all.length, truncated: lines.length < all.length };
}

export function redactedPythonOutputTail(text: string): BoundedPythonOutput {
  return boundPythonOutputTail(redactPythonOutput(text));
}

export interface BoundedLineLog {
  line: (text: string) => void;
  finish: () => void;
}

export function createBoundedRedactedLineLog(
  log: (message: string) => void,
  prefix: string
): BoundedLineLog {
  let emitted = 0;
  let omitted = 0;
  return {
    line: (text: string) => {
      if (emitted >= PYTHON_OUTPUT_MAX_LINES) {
        omitted++;
        return;
      }
      emitted++;
      const redacted = redactPythonOutput(text);
      log(
        `${prefix}${
          redacted.length > PYTHON_OUTPUT_MAX_LINE_CHARS
            ? `${redacted.slice(0, PYTHON_OUTPUT_MAX_LINE_CHARS)}...`
            : redacted
        }`
      );
    },
    finish: () => {
      if (omitted > 0) {
        log(`${prefix}${omitted} more line(s) omitted`);
      }
    },
  };
}
