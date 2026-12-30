import * as path from "node:path";
import { nodePlatform } from "./os-runtime.js";

export function filesystemIsCaseInsensitive(
  platform: NodeJS.Platform = nodePlatform()
): boolean {
  return platform === "darwin" || platform === "win32";
}

function pathCompareKey(
  value: string,
  platform: NodeJS.Platform
): string {
  const resolved = path.resolve(value);
  if (filesystemIsCaseInsensitive(platform)) {
    return resolved.toLowerCase();
  }
  return resolved;
}

export function pathsAreEqual(
  left: string,
  right: string,
  platform: NodeJS.Platform = nodePlatform()
): boolean {
  return pathCompareKey(left, platform) === pathCompareKey(right, platform);
}

export function isPathInsideRoot(
  child: string,
  root: string,
  platform: NodeJS.Platform = nodePlatform()
): boolean {
  const childKey = pathCompareKey(child, platform);
  const rootKey = pathCompareKey(root, platform);
  if (childKey === rootKey) {
    return true;
  }
  const prefix = rootKey.endsWith(path.sep) ? rootKey : rootKey + path.sep;
  return childKey.startsWith(prefix);
}

export function relativePathInsideRoot(
  root: string,
  child: string,
  platform: NodeJS.Platform = nodePlatform()
): string | undefined {
  const rootResolved = path.resolve(root);
  const childResolved = path.resolve(child);
  if (pathsAreEqual(rootResolved, childResolved, platform)) {
    return "";
  }
  if (!isPathInsideRoot(childResolved, rootResolved, platform)) {
    return undefined;
  }
  const prefixLength = rootResolved.endsWith(path.sep)
    ? rootResolved.length
    : rootResolved.length + 1;
  return childResolved.slice(prefixLength);
}
