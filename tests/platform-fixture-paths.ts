import * as path from "node:path";
import * as os from "node:os";
import { createHash } from "node:crypto";

export const FIXTURE_REPO_DIR = path.join(os.tmpdir(), "cursor-sync-fixture-repo");

export function md5OfResolvedDir(dir: string): string {
  return createHash("md5").update(path.resolve(dir), "utf8").digest("hex");
}

export const FIXTURE_REPO_MD5 = md5OfResolvedDir(FIXTURE_REPO_DIR);