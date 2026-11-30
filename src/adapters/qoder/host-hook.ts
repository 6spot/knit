import { desktopHostHook } from "../desktop-host-hook.js";

const rejectStartReason = "请使用 Qoder 自身工具与原生子 Agent 完成实现和检查。如需通过 knit run start 派发外部执行者，请在普通终端、Pi 或 Antigravity 中运行。";
const guidance = `Qoder 桌面主会话通过 Bash 使用 knit task、knit context --use、knit task close 和 knit deliver 管理任务与交付。${rejectStartReason}`;

export const qoderHostHook = desktopHostHook({ host: "qoder", projectDir: "QODER_PROJECT_DIR", guidance, rejectStartReason });
