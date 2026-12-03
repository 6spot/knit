import { hostProjectRoot } from "../../application/project-root.js";
import { object } from "./protocol.js";

export async function agyHostHook(event: string, input: unknown) {
  const payload = object(input);
  const sessionId = payload?.conversationId;
  const cwd = typeof payload?.cwd === "string" && payload.cwd ? payload.cwd : undefined;
  if (event === "SessionStart" || event === "PreInvocation") {
    if (typeof sessionId !== "string" || !sessionId) return {};
    const rootConversationId = payload?.rootConversationId;
    if (typeof rootConversationId === "string" && rootConversationId && rootConversationId !== sessionId) return {};
    const workspaces = Array.isArray(payload?.workspacePaths) ? payload.workspacePaths.filter((path): path is string => typeof path === "string" && !!path) : [];
    const root = hostProjectRoot(...(cwd ? [cwd, ...workspaces] : workspaces));
    if (root === null) return {};
    const { hostContext } = await import("../../application/host-hook.js");
    const text = hostContext(root, { host: "agy", sessionId });
    return text === null ? {} : { injectSteps: [{ systemMessage: { systemMessage: text } }] };
  }
  if (event !== "PreToolUse") return {};
  const tool = object(payload?.toolCall);
  const command = object(tool?.args)?.CommandLine;
  if (tool?.name !== "run_command" || typeof command !== "string") return { decision: "allow" };
  const defaultAgent = !process.env.KNIT_SESSION_AGENT ? 'KNIT_SESSION_AGENT="${KNIT_SESSION_AGENT:-antigravity}"' : undefined;
  const { inspectHostCommand } = await import("../../application/host-command.js");
  const { shellQuote } = await import("../../infrastructure/process.js");
  const checked = await inspectHostCommand(command, {
    session: typeof sessionId === "string" && sessionId ? `KNIT_HOST=agy KNIT_HOST_SESSION=${shellQuote(sessionId)}` : undefined,
    start: defaultAgent,
    validateEnv: defaultAgent,
  });
  return checked.command === command ? { decision: "allow" } : { decision: "allow", overwrite: { CommandLine: checked.command } };
}
