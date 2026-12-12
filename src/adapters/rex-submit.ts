import { spawn, spawnSync } from "node:child_process";

/** Rex 为新窗格设置独立的 REX_BLOCK。禁止 send 回落到当前焦点。 */
export function rexSubmission(parentBlock?: string) {
  const block = process.env.REX_BLOCK;
  if (!block || !/^block:[\w-]+$/.test(block) || block === parentBlock) return "无法定位 Rex 子窗格的 REX_BLOCK";
  const args = ["--autostart=false", "send"];
  const help = spawnSync("rex", [...args, "--help"], { encoding: "utf8", timeout: 5000, killSignal: "SIGKILL" });
  if (help.status !== 0 || !/^\s*(?:-b, )?--block\s/m.test(help.stdout) || !/^\s*--submit\s/m.test(help.stdout)) {
    return "无法确认本机 Rex 支持 send --block --submit，请检查 Rex 版本";
  }
  return (message: string) => {
    const child = spawn("rex", [...args, "--block", block, "--submit", "--", message], { stdio: "ignore" });
    const result = new Promise<string | null>((resolve) => {
      child.once("error", () => resolve("无法启动 rex send，任务尚未发送"));
      child.once("close", (code, signal) => resolve(code === 0 ? null : `rex send 失败（${signal ?? code}），任务送达未知`));
    });
    return { child, result };
  };
}
