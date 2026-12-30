import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import * as os from "node:os";

vi.mock("vscode", () => import("./__mocks__/vscode.js"));

function restoreProcessEnv(original: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(process.env)) {
    if (!Object.prototype.hasOwnProperty.call(original, key)) {
      delete process.env[key];
    }
  }
  for (const [key, value] of Object.entries(original)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

describe("paths", () => {
  const originalPlatform = process.platform;
  const originalEnv = { ...process.env };

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform });
    restoreProcessEnv(originalEnv);
  });

  describe("resolveSyncRoots", () => {
    it("resolves Windows paths", async () => {
      const { resolveSyncRoots } = await import("../src/paths.js");
      process.env["APPDATA"] = "C:\\Users\\test\\AppData\\Roaming";
      process.env["USERPROFILE"] = "C:\\Users\\test";

      const roots = resolveSyncRoots("win32");
      expect(roots.cursorUser).toBe(
        path.join("C:\\Users\\test\\AppData\\Roaming", "Cursor", "User")
      );
      expect(roots.dotCursor).toBe(path.join("C:\\Users\\test", ".cursor"));
    });

    it("resolves win32 cursorUser from APPDATA", async () => {
      const { resolveSyncRoots } = await import("../src/paths.js");
      process.env["APPDATA"] = "C:\\Users\\win32-appdata\\AppData\\Roaming";
      process.env["USERPROFILE"] = "C:\\Users\\win32-appdata";
      process.env["HOME"] = "C:\\Users\\ignored-home";

      const roots = resolveSyncRoots("win32");
      expect(roots.cursorUser).toBe(
        path.join("C:\\Users\\win32-appdata\\AppData\\Roaming", "Cursor", "User")
      );
      expect(roots.dotCursor).toBe(path.join("C:\\Users\\win32-appdata", ".cursor"));
    });

    it("falls back to USERPROFILE AppData Roaming when APPDATA is unset", async () => {
      const { resolveSyncRoots } = await import("../src/paths.js");
      delete process.env["APPDATA"];
      process.env["USERPROFILE"] = "C:\\Users\\win32-fallback";

      const roots = resolveSyncRoots("win32");
      expect(roots.cursorUser).toBe(
        path.join("C:\\Users\\win32-fallback", "AppData", "Roaming", "Cursor", "User")
      );
      expect(roots.dotCursor).toBe(path.join("C:\\Users\\win32-fallback", ".cursor"));
    });

    it("prefers USERPROFILE over HOME for win32 home resolution", async () => {
      const { resolveEffectiveUserHome } = await import("../src/paths.js");
      process.env["HOME"] = "C:\\Users\\ignored-home";
      process.env["USERPROFILE"] = "C:\\Users\\win32-profile";
      expect(resolveEffectiveUserHome("win32")).toBe("C:\\Users\\win32-profile");
    });

    it("resolves macOS paths", async () => {
      const { resolveSyncRoots } = await import("../src/paths.js");
      process.env["HOME"] = "/Users/mac-test";
      delete process.env["CURSOR_DOT_DIR"];

      const roots = resolveSyncRoots("darwin");
      expect(roots.cursorUser).toBe(
        path.join("/Users/mac-test", "Library", "Application Support", "Cursor", "User")
      );
      expect(roots.dotCursor).toBe(path.join("/Users/mac-test", ".cursor"));
    });

    it("resolves Linux paths with default XDG", async () => {
      const { resolveSyncRoots, resolveEffectiveUserHome } = await import("../src/paths.js");
      delete process.env["XDG_CONFIG_HOME"];
      const home = resolveEffectiveUserHome("linux");

      const roots = resolveSyncRoots("linux");
      expect(roots.cursorUser).toBe(
        path.join(home, ".config", "Cursor", "User")
      );
      expect(roots.dotCursor).toBe(path.join(home, ".cursor"));
    });

    it("derives cursorUser from extension globalStorageUri", async () => {
      const { deriveCursorUserDirFromGlobalStorage, resolveSyncRoots } = await import(
        "../src/paths.js"
      );
      const userDir = "/custom/user-data/User";
      const globalStorage = `${userDir}/globalStorage/MarceloBarella.cursor-sync`;
      expect(deriveCursorUserDirFromGlobalStorage({ fsPath: globalStorage } as never)).toBe(
        userDir
      );
      const roots = resolveSyncRoots("linux", {
        globalStorageUri: { fsPath: globalStorage },
      } as never);
      expect(roots.cursorUser).toBe(userDir);
    });

    it("honors CURSOR_DOT_DIR for dotCursor", async () => {
      const { resolveSyncRoots } = await import("../src/paths.js");
      process.env["CURSOR_DOT_DIR"] = "/alt/dot-cursor";
      const roots = resolveSyncRoots("linux");
      expect(roots.dotCursor).toBe("/alt/dot-cursor");
      delete process.env["CURSOR_DOT_DIR"];
    });

    it("honors HOME and CURSOR_DOT_DIR on macOS", async () => {
      const { resolveSyncRoots, resolveEffectiveUserHome } = await import("../src/paths.js");
      process.env["HOME"] = "/tmp/mac-iso-home";
      process.env["CURSOR_DOT_DIR"] = "/tmp/mac-alt-dot";
      expect(resolveEffectiveUserHome("darwin")).toBe("/tmp/mac-iso-home");
      const roots = resolveSyncRoots("darwin");
      expect(roots.cursorUser).toBe(
        path.join("/tmp/mac-iso-home", "Library", "Application Support", "Cursor", "User")
      );
      expect(roots.dotCursor).toBe("/tmp/mac-alt-dot");
    });

    it("derives macOS cursorUser from Application Support globalStorageUri", async () => {
      const { deriveCursorUserDirFromGlobalStorage, resolveSyncRoots } = await import(
        "../src/paths.js"
      );
      process.env["HOME"] = "/Users/mac-test";
      delete process.env["CURSOR_DOT_DIR"];
      const userDir = path.join(
        "/Users/mac-test",
        "Library",
        "Application Support",
        "Cursor",
        "User"
      );
      const globalStorage = path.join(
        userDir,
        "globalStorage",
        "MarceloBarella.cursor-sync"
      );
      expect(
        deriveCursorUserDirFromGlobalStorage({ fsPath: globalStorage } as never)
      ).toBe(userDir);
      const roots = resolveSyncRoots("darwin", {
        globalStorageUri: { fsPath: globalStorage },
      } as never);
      expect(roots.cursorUser).toBe(userDir);
      expect(roots.dotCursor).toBe(path.join("/Users/mac-test", ".cursor"));
    });

    it("uses process.env.HOME for dotCursor when set (QA isolation)", async () => {
      const { resolveSyncRoots, resolveEffectiveUserHome } = await import("../src/paths.js");
      process.env["HOME"] = "/tmp/iso-home";
      delete process.env["CURSOR_DOT_DIR"];
      expect(resolveEffectiveUserHome("linux")).toBe("/tmp/iso-home");
      const roots = resolveSyncRoots("linux");
      expect(roots.dotCursor).toBe(path.join("/tmp/iso-home", ".cursor"));
      expect(roots.cursorUser).toBe(
        path.join("/tmp/iso-home", ".config", "Cursor", "User")
      );
    });

    it("resolves Linux paths with custom XDG_CONFIG_HOME", async () => {
      const { resolveSyncRoots } = await import("../src/paths.js");
      process.env["XDG_CONFIG_HOME"] = "/custom/config";

      const roots = resolveSyncRoots("linux");
      expect(roots.cursorUser).toBe(
        path.join("/custom/config", "Cursor", "User")
      );
    });
  });

  describe("macOS Nightly and case-insensitive paths", () => {
    it("adds Cursor Nightly sibling state.vscdb and workspaceStorage roots", async () => {
      const {
        globalStateVscdbPathsFromRoots,
        workspaceStorageRootsFromCursorUser,
      } = await import("../src/paths.js");
      const cursorUser = path.join(
        "/Users/mac-test",
        "Library",
        "Application Support",
        "Cursor",
        "User"
      );
      const nightlyUser = path.join(
        "/Users/mac-test",
        "Library",
        "Application Support",
        "Cursor Nightly",
        "User"
      );
      expect(
        globalStateVscdbPathsFromRoots({
          cursorUser,
          dotCursor: "/Users/mac-test/.cursor",
        })
      ).toEqual([
        path.join(cursorUser, "globalStorage", "state.vscdb"),
        path.join(nightlyUser, "globalStorage", "state.vscdb"),
      ]);
      expect(workspaceStorageRootsFromCursorUser(cursorUser)).toEqual([
        path.join(cursorUser, "workspaceStorage"),
        path.join(nightlyUser, "workspaceStorage"),
      ]);
    });

    it("does not invent a Nightly sibling when already on Cursor Nightly", async () => {
      const { globalStateVscdbPathsFromRoots } = await import("../src/paths.js");
      const nightlyUser = path.join(
        "/Users/mac-test",
        "Library",
        "Application Support",
        "Cursor Nightly",
        "User"
      );
      expect(
        globalStateVscdbPathsFromRoots({
          cursorUser: nightlyUser,
          dotCursor: "/Users/mac-test/.cursor",
        })
      ).toEqual([path.join(nightlyUser, "globalStorage", "state.vscdb")]);
    });

    it("treats APFS paths as equal regardless of case on darwin", async () => {
      const { isPathInsideRoot, pathsAreEqual, relativePathInsideRoot } =
        await import("../src/fs-path-compare.js");
      const root = "/Users/mac-test/Library/Application Support/Cursor/User";
      const child = "/Users/mac-test/Library/Application Support/Cursor/user/Settings.json";
      expect(pathsAreEqual(root, root.toLowerCase(), "darwin")).toBe(true);
      expect(pathsAreEqual(root, root.toLowerCase(), "linux")).toBe(false);
      expect(isPathInsideRoot(child, root, "darwin")).toBe(true);
      expect(isPathInsideRoot(child, root, "linux")).toBe(false);
      expect(relativePathInsideRoot(root, child, "darwin")).toBe("Settings.json");
      expect(relativePathInsideRoot(root, child, "linux")).toBeUndefined();
    });
  });

  describe("syncKeyToGistFileName / gistFileNameToSyncKey", () => {
    it("converts slashes to double dashes", async () => {
      const { syncKeyToGistFileName } = await import("../src/paths.js");
      expect(syncKeyToGistFileName("cursor-user/settings.json")).toBe(
        "cursor-user--settings.json"
      );
      expect(syncKeyToGistFileName("dot-cursor/skills/coding/template.txt")).toBe(
        "dot-cursor--skills--coding--template.txt"
      );
    });

    it("converts double dashes back to slashes", async () => {
      const { gistFileNameToSyncKey } = await import("../src/paths.js");
      expect(gistFileNameToSyncKey("cursor-user--settings.json")).toBe(
        "cursor-user/settings.json"
      );
      expect(gistFileNameToSyncKey("dot-cursor--skills--coding--template.txt")).toBe(
        "dot-cursor/skills/coding/template.txt"
      );
    });

    it("normalizes nested sync keys to forward slashes for gist file names", async () => {
      const { syncKeyToGistFileName, gistFileNameToSyncKey } = await import("../src/paths.js");
      const syncKey = "cursor-user/snippets/ts.json";
      const gistName = syncKeyToGistFileName(syncKey);
      expect(gistName).toBe("cursor-user--snippets--ts.json");
      expect(gistName.includes("/")).toBe(false);
      expect(gistName.includes("\\")).toBe(false);
      expect(gistFileNameToSyncKey(gistName)).toBe(syncKey);
    });
  });

  describe("globalStateVscdbPathsFromRoots", () => {
    it("includes Cursor Nightly state.vscdb for platform-native Cursor User roots", async () => {
      const { globalStateVscdbPathsFromRoots, workspaceStorageRootsFromCursorUser } =
        await import("../src/paths.js");
      const cursorUser = path.join("CursorRoot", "Cursor", "User");
      const roots = {
        cursorUser,
        dotCursor: path.join("CursorRoot", ".cursor"),
      };
      const dbPaths = globalStateVscdbPathsFromRoots(roots);
      expect(dbPaths[0]).toBe(path.join(cursorUser, "globalStorage", "state.vscdb"));
      expect(dbPaths).toHaveLength(2);
      expect(dbPaths[1]).toBe(
        path.join("CursorRoot", "Cursor Nightly", "User", "globalStorage", "state.vscdb")
      );
      expect(workspaceStorageRootsFromCursorUser(cursorUser)).toEqual([
        path.join(cursorUser, "workspaceStorage"),
        path.join("CursorRoot", "Cursor Nightly", "User", "workspaceStorage"),
      ]);
    });

    it.runIf(process.platform === "win32")(
      "maps backslash Cursor User roots to Cursor Nightly paths",
      async () => {
        const { globalStateVscdbPathsFromRoots, workspaceStorageRootsFromCursorUser } =
          await import("../src/paths.js");
        const cursorUser = "C:\\Users\\test\\AppData\\Roaming\\Cursor\\User";
        const dbPaths = globalStateVscdbPathsFromRoots({
          cursorUser,
          dotCursor: "C:\\Users\\test\\.cursor",
        });
        expect(dbPaths).toEqual([
          "C:\\Users\\test\\AppData\\Roaming\\Cursor\\User\\globalStorage\\state.vscdb",
          "C:\\Users\\test\\AppData\\Roaming\\Cursor Nightly\\User\\globalStorage\\state.vscdb",
        ]);
        expect(workspaceStorageRootsFromCursorUser(cursorUser)).toEqual([
          "C:\\Users\\test\\AppData\\Roaming\\Cursor\\User\\workspaceStorage",
          "C:\\Users\\test\\AppData\\Roaming\\Cursor Nightly\\User\\workspaceStorage",
        ]);
      }
    );
  });

  describe("syncKeyToAbsolutePath", () => {
    it("joins forward-slash sync keys onto native roots", async () => {
      const { syncKeyToAbsolutePath } = await import("../src/paths.js");
      const roots = {
        cursorUser: path.join("sync-root", "Cursor", "User"),
        dotCursor: path.join("sync-root", ".cursor"),
      };
      expect(syncKeyToAbsolutePath("cursor-user/snippets/ts.json", roots)).toBe(
        path.join(roots.cursorUser, "snippets", "ts.json")
      );
      expect(syncKeyToAbsolutePath("dot-cursor/skills/coding/SKILL.md", roots)).toBe(
        path.join(roots.dotCursor, "skills", "coding", "SKILL.md")
      );
    });
  });

  describe("enumerateSyncFiles", () => {
    const tmpDir = path.join(os.tmpdir(), "cursor-sync-test-paths-" + Date.now());

    beforeEach(async () => {
      const cursorUser = path.join(tmpDir, "cursorUser");
      const dotCursor = path.join(tmpDir, "dotCursor");

      await fs.mkdir(path.join(cursorUser, "snippets"), { recursive: true });
      await fs.mkdir(path.join(cursorUser, "vsix"), { recursive: true });
      await fs.mkdir(path.join(dotCursor, "rules"), { recursive: true });
      await fs.mkdir(path.join(dotCursor, "skills", "coding"), { recursive: true });
      await fs.mkdir(path.join(dotCursor, "extensions"), { recursive: true });
      await fs.mkdir(path.join(dotCursor, "logs"), { recursive: true });

      await fs.writeFile(path.join(cursorUser, "settings.json"), "{}");
      await fs.writeFile(path.join(cursorUser, "keybindings.json"), "[]");
      await fs.writeFile(
        path.join(cursorUser, "snippets", "ts.json"),
        "{}"
      );
      await fs.writeFile(path.join(cursorUser, "vsix", "sample.vsix"), "PK\u0003\u0004");
      await fs.writeFile(
        path.join(dotCursor, "rules", "test.mdc"),
        "rule"
      );
      await fs.writeFile(
        path.join(dotCursor, "skills", "coding", "SKILL.md"),
        "skill"
      );
      await fs.mkdir(path.join(dotCursor, "skills-cursor", "demo"), { recursive: true });
      await fs.writeFile(
        path.join(dotCursor, "skills-cursor", "demo", "SKILL.md"),
        "builtin"
      );
      await fs.writeFile(
        path.join(dotCursor, "skills", "coding", "template.txt"),
        "template"
      );
      await fs.writeFile(
        path.join(dotCursor, "extensions", "ext.json"),
        "{}"
      );
      await fs.writeFile(path.join(dotCursor, "logs", "app.log"), "log");
    });

    afterEach(async () => {
      await fs.rm(tmpDir, { recursive: true, force: true });
    });

    it("includes matching files and excludes denylisted directories", async () => {
      const { enumerateSyncFiles } = await import("../src/paths.js");
      const roots = {
        cursorUser: path.join(tmpDir, "cursorUser"),
        dotCursor: path.join(tmpDir, "dotCursor"),
      };
      const mockContext = {
        globalStorageUri: { fsPath: path.join(tmpDir, "cursorUser", "globalStorage", "ext") },
      } as unknown as import("vscode").ExtensionContext;
      const files = await enumerateSyncFiles(mockContext, roots);
      const keys = files.map((f) => f.relativeSyncKey);

      expect(keys).toContain("cursor-user/settings.json");
      expect(keys).toContain("cursor-user/keybindings.json");
      expect(keys).toContain("cursor-user/snippets/ts.json");
      expect(keys).toContain("cursor-user/vsix/sample.vsix");
      expect(keys).toContain("dot-cursor/rules/test.mdc");
      expect(keys).toContain("dot-cursor/skills/coding/SKILL.md");
      expect(keys).toContain("dot-cursor/skills/coding/template.txt");
      expect(keys).not.toContain("dot-cursor/skills-cursor/demo/SKILL.md");

      expect(keys).not.toContain("dot-cursor/extensions/ext.json");
      expect(keys).not.toContain("dot-cursor/logs/app.log");
      for (const key of keys) {
        expect(key.includes("\\")).toBe(false);
        expect(key.includes("/")).toBe(true);
      }
    });

    it("F7: excludes generated __pycache__, *.pyc, *.pyo and .DS_Store files from push and local scans", async () => {
      const scripts = path.join(tmpDir, "dotCursor", "skills", "transport-chat", "scripts");
      await fs.mkdir(path.join(scripts, "__pycache__"), { recursive: true });
      await fs.writeFile(path.join(scripts, "cursor_chat_io.py"), "print(1)");
      await fs.writeFile(
        path.join(scripts, "__pycache__", "cursor_chat_io.cpython-313.pyc"),
        "bytecode"
      );
      await fs.writeFile(path.join(scripts, "stray.pyc"), "bytecode");
      await fs.writeFile(path.join(scripts, "opt.pyo"), "bytecode");
      await fs.writeFile(path.join(scripts, ".DS_Store"), "finder");
      const { enumerateSyncFiles, getSyncEnumerationConfig, isSyncKeyExcludedByConfig } =
        await import("../src/paths.js");
      const roots = {
        cursorUser: path.join(tmpDir, "cursorUser"),
        dotCursor: path.join(tmpDir, "dotCursor"),
      };
      const mockContext = {
        globalStorageUri: { fsPath: path.join(tmpDir, "cursorUser", "globalStorage", "ext") },
      } as unknown as import("vscode").ExtensionContext;

      const keys = (await enumerateSyncFiles(mockContext, roots)).map((f) => f.relativeSyncKey);

      expect(keys).toContain("dot-cursor/skills/transport-chat/scripts/cursor_chat_io.py");
      expect(keys.filter((key) => /__pycache__|\.py[co]$|\.DS_Store$/.test(key))).toEqual([]);
      const enumConfig = getSyncEnumerationConfig(mockContext);
      expect(
        isSyncKeyExcludedByConfig(
          "dot-cursor/skills/transport-chat/scripts/__pycache__/cursor_chat_io.cpython-313.pyc",
          enumConfig
        )
      ).toBe(true);
      expect(
        isSyncKeyExcludedByConfig(
          "dot-cursor/skills/transport-chat/scripts/cursor_chat_io.py",
          enumConfig
        )
      ).toBe(false);
    });

    it("excludes files exceeding max size", async () => {
      const largePath = path.join(tmpDir, "cursorUser", "settings.json");
      const largeContent = Buffer.alloc(600 * 1024, "x");
      await fs.writeFile(largePath, largeContent);

      const { enumerateSyncFiles } = await import("../src/paths.js");
      const roots = {
        cursorUser: path.join(tmpDir, "cursorUser"),
        dotCursor: path.join(tmpDir, "dotCursor"),
      };
      const mockContext = {
        globalStorageUri: { fsPath: path.join(tmpDir, "cursorUser", "globalStorage", "ext") },
      } as unknown as import("vscode").ExtensionContext;
      const files = await enumerateSyncFiles(mockContext, roots);
      const keys = files.map((f) => f.relativeSyncKey);

      expect(keys).not.toContain("cursor-user/settings.json");
    });

    it("allows .vsix files larger than maxFileSizeKB", async () => {
      await fs.mkdir(path.join(tmpDir, "cursorUser", "vsix"), { recursive: true });
      const vsixPath = path.join(tmpDir, "cursorUser", "vsix", "big.vsix");
      await fs.writeFile(vsixPath, Buffer.alloc(600 * 1024, "y"));

      const { enumerateSyncFiles } = await import("../src/paths.js");
      const roots = {
        cursorUser: path.join(tmpDir, "cursorUser"),
        dotCursor: path.join(tmpDir, "dotCursor"),
      };
      const mockContext = {
        globalStorageUri: { fsPath: path.join(tmpDir, "cursorUser", "globalStorage", "ext") },
      } as unknown as import("vscode").ExtensionContext;
      const files = await enumerateSyncFiles(mockContext, roots);
      const keys = files.map((f) => f.relativeSyncKey);

      expect(keys).toContain("cursor-user/vsix/big.vsix");
    });
  });
});
