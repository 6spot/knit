import { desktopHostHook } from "../desktop-host-hook.js";

const guidance = [
  "WorkBuddy 是桌面 GUI 主会话宿主，仅通过 Bash 使用 Knit 管理任务与交付（knit task / knit context --use <id> / knit task close / knit deliver）。",
  "实现与独立检查全程使用 WorkBuddy 自身工具与原生子 Agent 完成，不调用 knit run start 派发外部 CLI（WorkBuddy 桌面沙箱会拦截外部执行者子进程；如确需外部执行者，请提示用户在普通终端、Pi 或 Antigravity 中运行 knit run start <id>）。",
].join("\n");

const rejectStartReason = "WorkBuddy 桌面端不支持派发外部 CLI 执行者（桌面沙箱会拦截外部执行者进程）。请直接使用 WorkBuddy 自身工具与原生子 Agent 完成实现和检查，再运行 knit task close 与 knit deliver；如确需外部执行者，请在普通终端、Pi 或 Antigravity 中运行 knit run start。";

export const workbuddyHostHook = desktopHostHook({ host: "workbuddy", projectDir: "CODEBUDDY_PROJECT_DIR", guidance, rejectStartReason });
