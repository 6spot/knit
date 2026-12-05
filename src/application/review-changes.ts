import { closeSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { addedLineHits, scanUnifiedDiff, type GateHit } from "../domain/gate-hits.js";
import { gitSync } from "../infrastructure/process.js";

const gitArgs = ["--literal-pathspecs", "-c", "core.quotePath=false"];
const diffArgs = [...gitArgs, "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/"];
const maxPatchBytes = 8192;

function* fileLines(path: string, skipBinary = false) {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    const decoder = new StringDecoder("utf8");
    let tail = "";
    for (let size; (size = readSync(fd, buffer)) > 0;) {
      const chunk = buffer.subarray(0, size);
      if (skipBinary && chunk.includes(0)) return;
      const lines = decoder.write(chunk).split("\n");
      lines[0] = tail + lines[0];
      tail = lines.pop()!;
      yield* lines;
    }
    if (tail) yield tail + decoder.end();
  } finally { closeSync(fd); }
}

/** Git 将补丁写入临时目录，使扫描范围独立于交接预算和子进程 stdout 的缓冲上限。 */
export function inspectChangePatch(root: string, tracked: readonly string[] | undefined, untracked: readonly string[], includePatch = false) {
  const examples: string[] = [];
  let count = 0;
  let incomplete = false;
  function collect(hits: Iterable<GateHit>) {
    for (const hit of hits) {
      if (count < 10) examples.push(`${hit.path}:${hit.line} ${hit.marker}`);
      count++;
    }
  }
  function trackedPatch(paths: readonly string[] | undefined): string | null {
    if (paths?.length === 0) return "";
    if (!includePatch && paths && paths.length > 1 && Buffer.byteLength(paths.join("\0")) > 64 * 1024) {
      const mid = Math.ceil(paths.length / 2);
      trackedPatch(paths.slice(0, mid));
      trackedPatch(paths.slice(mid));
      return null;
    }
    const temp = mkdtempSync(join(tmpdir(), "knit-diff-"));
    try {
      const file = join(temp, "patch");
      const result = gitSync([...diffArgs, `--output=${file}`, "--unified=1", "HEAD", "--", ...(paths ?? [])], root);
      if (result.code !== 0) throw new Error(result.stderr);
      collect(scanUnifiedDiff(fileLines(file)));
      return includePatch && statSync(file).size <= maxPatchBytes ? readFileSync(file, "utf8") : null;
    } finally { rmSync(temp, { recursive: true, force: true }); }
  }
  let patch: string | null = null;
  try { patch = trackedPatch(tracked); } catch { incomplete = true; }
  for (const path of untracked) {
    if (/\.md$/i.test(path)) continue;
    try {
      const file = join(root, path);
      if (!lstatSync(file).isFile()) continue;
      let line = 0;
      for (const text of fileLines(file, true)) collect(addedLineHits(path, ++line, text));
    } catch { incomplete = true; }
  }
  const notice = [
    ...(count ? [`疑似削弱门禁的改动${count > examples.length ? `（前 ${examples.length} 条，共 ${count} 条）` : ""}：`, ...examples] : []),
    ...(incomplete ? ["部分改动未能扫描，请按路径核对。"] : []),
  ].join("\n");
  return { patch, notice };
}

export function reviewChanges(worktree: string, paths?: readonly string[]) {
  if (paths?.length === 0) return null;
  const pathspec = ["--", ...(paths ?? [])];
  const stat = gitSync([...diffArgs, "--stat", "HEAD", ...pathspec], worktree);
  const untracked = gitSync([...gitArgs, "ls-files", "-z", "--others", "--exclude-standard", ...pathspec], worktree);
  if (stat.code !== 0 || untracked.code !== 0) throw new Error(`无法读取 Worktree 改动摘要：${stat.stderr}${untracked.stderr}`);
  if (!stat.stdout && !untracked.stdout) return null;
  const names = untracked.stdout.split("\0").filter(Boolean);
  const listing = [...names.slice(0, 200), ...(names.length > 200 ? [`等共 ${names.length} 个文件`] : [])];
  const { patch, notice } = inspectChangePatch(worktree, stat.stdout ? paths : [], names, true);
  const summary = [stat.stdout.trimEnd(), listing.length && `未跟踪文件：\n${listing.join("\n")}`, notice].filter(Boolean).join("\n\n");
  return { summary, patch };
}
