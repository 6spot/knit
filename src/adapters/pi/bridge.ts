/** Pi 主会话桥接。每个扩展实例使用项目壳传入的根目录。 */
import { registerContext, type LoadPiTui, type Pi } from "./bridge-context.js";
import { registerMonitor } from "./bridge-monitor.js";
import { registerTools } from "./bridge-tools.js";

export { appendBatchUsage } from "./bridge-monitor.js";

export async function registerPiBridge(pi: Pi, root: string, loadPiTui: LoadPiTui): Promise<void> {
  if (pi.registerMessageRenderer) {
    const { Text } = await loadPiTui("@earendil-works/pi-tui");
    pi.registerMessageRenderer("knit.run-ended", (message, { outputPad }, theme) => {
      const body = typeof message.content === "string" ? message.content : message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
      return new Text(`${theme.fg("customMessageLabel", "[KNIT WAKE]")}\n${body}`, outputPad, 1, (line) => theme.bg("customMessageBg", line));
    });
  }
  const monitor = registerMonitor(pi, root);
  registerTools(pi, root, monitor.trackRun);
  registerContext(pi, root, monitor);
}
