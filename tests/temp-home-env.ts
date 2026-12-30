import * as path from "node:path";

const HOME_ENV_KEYS = ["HOME", "USERPROFILE", "APPDATA"] as const;

/** Points every home variable the extension reads at `home`; call the returned function to restore. */
export function useTempHomeEnv(home: string): () => void {
  const saved = HOME_ENV_KEYS.map((key) => [key, process.env[key]] as const);
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.APPDATA = path.join(home, "AppData", "Roaming");
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };
}

export function cursorUserDirUnderHome(home: string): string {
  return process.platform === "win32"
    ? path.join(home, "AppData", "Roaming", "Cursor", "User")
    : path.join(home, ".config", "Cursor", "User");
}
