import { hostProjectRoot } from "../application/project-root.js";

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

interface DesktopHost {
  host: string;
  projectDir: string;
  guidance: string;
  rejectStartReason: string;
}

export function desktopHostHook(host: DesktopHost) {
  return async (event: string, input: unknown) => {
    const payload = record(input);
    const sessionId = payload?.session_id;
    if (event === "session-start" || event === "user-prompt-submit") {
      if (typeof sessionId !== "string" || !sessionId) return null;
      const cwd = (typeof payload?.cwd === "string" && payload.cwd) || process.env[host.projectDir] || process.env.CLAUDE_PROJECT_DIR || process.cwd();
      const root = hostProjectRoot(cwd);
      if (root === null) return null;
      const { hostContext } = await import("../application/host-hook.js");
      const text = hostContext(root, { host: host.host, sessionId }, host.guidance, "native");
      return text === null ? null : { hookSpecificOutput: {
        hookEventName: event === "session-start" ? "SessionStart" : "UserPromptSubmit", additionalContext: text,
      } };
    }
    const toolInput = record(payload?.tool_input);
    if (event !== "pre-tool-use" || payload?.tool_name !== "Bash" || typeof toolInput?.command !== "string") return null;
    const { checkHostCommand } = await import("../application/host-command.js");
    const { shellQuote } = await import("../infrastructure/process.js");
    const checked = await checkHostCommand(toolInput.command, {
      session: typeof sessionId === "string" && sessionId ? `KNIT_HOST=${host.host} KNIT_HOST_SESSION=${shellQuote(sessionId)}` : undefined,
    }, { rejectStartReason: host.rejectStartReason });
    if (checked.reason) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: checked.reason } };
    return checked.command === toolInput.command ? null : { hookSpecificOutput: {
      hookEventName: "PreToolUse", updatedInput: { ...toolInput, command: checked.command },
    } };
  };
}
