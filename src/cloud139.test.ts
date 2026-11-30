import assert from "node:assert/strict";
import cp from "node:child_process";
import fs from "node:fs";
import test from "node:test";
import { uploadToRemote } from "./cloud139";
import { config } from "./config";
import { LIGHT_TIMEOUT } from "./const";
import * as platform from "./platform";
import { Ok } from "ts-results";

test("allows 30 minutes per upload without extending metadata timeouts", (t) => {
  const remoteEnabled = config.REMOTE_ENABLE;
  config.REMOTE_ENABLE = true;
  const calls: { command: string; timeout: number; killSignal: string }[] = [];
  t.mock.method(platform, "where", () => new Ok("cloud139"));
  t.mock.method(cp, "execFileSync", (...parameters: unknown[]) => {
    const args = parameters[1] as string[];
    const { timeout, killSignal } = parameters[2] as cp.ExecFileSyncOptions;
    const command = args[0] === "--format" ? args[2] : args[0];
    if (command === "upload") {
      assert.deepEqual(args.slice(0, 3), ["--format", "ndjson", "upload"]);
    }
    assert.ok(timeout !== undefined && typeof killSignal === "string");
    calls.push({ command, timeout, killSignal });
    if (command === "ls") {
      fs.writeFileSync(
        args[3],
        JSON.stringify({ items: [{ name: "test.7z" }] }),
      );
    }
    return Buffer.from("");
  });
  try {
    // 两个文件分别获得完整上传限时，上传前的查询和删除仍使用短超时。
    assert.equal(uploadToRemote("test.7z", "test").ok, true);
    assert.equal(uploadToRemote("test.7z", "test").ok, true);
    assert.deepEqual(
      calls,
      ["ls", "rm", "upload", "ls", "rm", "upload"].map((command) => ({
        command,
        timeout: command === "upload" ? 30 * 60_000 : LIGHT_TIMEOUT,
        killSignal: "SIGKILL",
      })),
    );
    assert.equal(LIGHT_TIMEOUT, 30_000);
  } finally {
    config.REMOTE_ENABLE = remoteEnabled;
    t.mock.restoreAll();
  }
});

test("reports cloud139 upload timeouts using NDJSON snapshots", (t) => {
  const remoteEnabled = config.REMOTE_ENABLE;
  config.REMOTE_ENABLE = true;
  t.after(() => {
    config.REMOTE_ENABLE = remoteEnabled;
  });
  t.mock.method(platform, "where", () => new Ok("cloud139"));
  const header = { schema_version: 1, command: "upload" };
  const snapshot = JSON.stringify({
    ...header,
    event: "transfer_progress",
    bytes_processed: 2 * 1024 * 1024,
    bytes_confirmed: 1024 * 1024,
    total_bytes: 4 * 1024 * 1024,
    average_bytes_per_sec: 512 * 1024,
  });
  let failure: Error;
  let elapsedMs = 0;
  let now = 0;
  const commands: string[] = [];
  t.mock.method(performance, "now", () => now);
  t.mock.method(cp, "execFileSync", (_command: string, args: string[]) => {
    if (args[0] === "ls") {
      commands.push("ls");
      fs.writeFileSync(args[3], JSON.stringify({ items: [] }));
      return Buffer.alloc(0);
    }
    assert.deepEqual(args.slice(0, 3), ["--format", "ndjson", "upload"]);
    commands.push("upload");
    now += elapsedMs;
    throw failure;
  });

  const progress =
    /50\.0% .*2\.00MB\/4\.00MB processed.*1\.00MB confirmed.*512\.00KB\/s/;
  for (const example of [
    {
      code: "ETIMEDOUT",
      stdout: Buffer.from(`${snapshot}\n{"event":`),
      elapsed: 30 * 60_000,
      expected: /timed out after 30\.0 min/,
      progress,
    },
    {
      stdout: Buffer.from(
        [
          snapshot,
          JSON.stringify({
            ...header,
            event: "command_finished",
            error_code: "timeout",
          }),
        ].join("\n"),
      ),
      elapsed: 40_000,
      expected: /timed out after 40\.0 s/,
      progress,
    },
    {
      code: "ETIMEDOUT",
      elapsed: 30 * 60_000,
      expected: /progress and average speed unavailable/,
    },
    {
      stdout: Buffer.from(snapshot),
      stderr: Buffer.from("unexpected server error"),
      elapsed: 40_000,
      expected: /^Error:Can't upload target file$/,
    },
  ]) {
    commands.length = 0;
    elapsedMs = example.elapsed;
    failure = Object.assign(new Error("upload failed"), {
      code: example.code,
      stdout: example.stdout,
      stderr: example.stderr,
    });
    const result = uploadToRemote("test.7z", "test");
    assert.ok(result.err);
    assert.match(result.val, example.expected);
    if (example.progress) assert.match(result.val, example.progress);
    assert.deepEqual(commands, ["ls", "upload", "ls"]);
  }
});
