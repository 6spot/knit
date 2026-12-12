import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectHostCommand } from "../dist/application/host-command.js";

test("Pi 从 Shell 参数识别派发、整批取消和成员取消", async () => {
  const start = { action: "start", taskId: "fixture" };
  const cancel = { action: "cancel", taskId: "fixture" };
  const member = { ...cancel, member: true };
  for (const [command, expected] of [
    ["AGY_CLI_DISABLE_AUTO_UPDATE=true KNIT_AGY_BIN=/bin/agy knit run start fixture", [start]],
    ['env KNIT_AGY_BIN="$AGY" knit run start --instruction "改一处" --stage=review fixture', [start]],
    ["env -u KNIT_PI_BIN knit run cancel fixture", [cancel]],
    ["false && knit run start fixture || true", [{ ...start, needsReceipt: true }]],
    ["echo 'knit run start fixture'", []],
    ["knit run start fixture --help", []], ["knit run cancel fixture -h", []],
    ["knit run cancel --run member fixture", [member]], ["knit run cancel fixture --run=member", [member]],
    ['knit run cancel fixture "--run=$RUN"', [member]], ['knit run start "$TASK"', []],
    ["knit run status fixture", []],
  ]) assert.deepEqual((await inspectHostCommand(command)).runActions ?? [], expected, command);
});
