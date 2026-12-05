import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, posix, resolve, sep } from "node:path";
import { InfrastructureError } from "./fs.js";

/** 已有路径取真实位置，缺失尾段逐级拼回。悬空链接或无法核实的目录返回 null。 */
export function resolveWithMissingTail(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
    const parent = dirname(path);
    const real = parent === path ? null : resolveWithMissingTail(parent);
    if (real === null) return null;
    // 先按磁盘解析父级，再检查末段本身，避免尾随分隔符让 lstat 解引用。
    const candidate = join(real, basename(path));
    return lstatSync(candidate, { throwIfNoEntry: false })?.isSymbolicLink() ? null : candidate;
  }
}

/**
 * 项目内相对路径解析；拒绝绝对路径、NUL、`..` 越界，
 * 并用 realpath 核实既有父目录未通过符号链接逃出项目根。
 */
export function safeJoin(root: string, relativePath: string): string {
  if (relativePath.includes("\0")) {
    throw new InfrastructureError("path_escape", `path contains NUL: ${JSON.stringify(relativePath)}`);
  }
  if (isAbsolute(relativePath)) {
    throw new InfrastructureError("path_escape", `path is absolute: ${relativePath}`);
  }
  const realRoot = realpathSync.native(root);
  const prefix = realRoot.endsWith(sep) ? realRoot : realRoot + sep;
  const target = resolve(realRoot, relativePath);
  if (target !== realRoot && !target.startsWith(prefix)) {
    throw new InfrastructureError("path_escape", `path escapes project root: ${relativePath}`);
  }
  const realTarget = resolveWithMissingTail(target);
  if (realTarget === null || (realTarget !== realRoot && !realTarget.startsWith(prefix))) {
    throw new InfrastructureError("path_escape", `cannot resolve path within project root: ${relativePath}`);
  }
  return realTarget;
}

/**
 * 项目内的相对路径规整后的写法：用 `/` 分隔，去掉开头的 `./`。
 * 绝对路径和跑出项目根的路径返回 null。只看写法，不看文件在不在。
 */
export function projectRelative(path: string): string | null {
  if (path === "" || path.includes("\0") || isAbsolute(path)) return null;
  const normalized = posix.normalize(path);
  return normalized === ".." || normalized.startsWith("../") ? null : normalized;
}
