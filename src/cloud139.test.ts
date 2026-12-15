import assert from "node:assert/strict";
import cp from "node:child_process";
import fs from "node:fs";
import test from "node:test";
import { uploadToRemote } from "./cloud139";
import { config } from "./config";
import { LIGHT_TIMEOUT } from "./const";
import * as platform from "./platform";
import { Ok } from "ts-results";

test("omits the Bot upload timeout and keeps metadata timeouts", (t) => {
  const remoteEnabled = config.REMOTE_ENABLE;
  config.REMOTE_ENABLE = true;
  t.after(() => {
    config.REMOTE_ENABLE = remoteEnabled;
  });

  let size = 0;
  const calls: {
    command: string;
    timeout: number | undefined;
    killSignal: string;
  }[] = [];
  t.mock.method(fs, "statSync", () => ({ size, isFile: () => true }));
  t.mock.method(platform, "where", () => new Ok("cloud139"));
  t.mock.method(cp, "execFileSync", (...parameters: unknown[]) => {
    const args = parameters[1] as string[];
    const { timeout, killSignal } = parameters[2] as cp.ExecFileSyncOptions;
    const command = args[0] === "--format" ? args[2] : args[0];
    if (command === "upload") {
      assert.deepEqual(args.slice(0, 3), ["--format", "ndjson", "upload"]);
    }
    assert.ok(typeof killSignal === "string");
    calls.push({ command, timeout, killSignal });
    if (command === "ls") {
      fs.writeFileSync(
        args[3],
        JSON.stringify({ items: [{ name: "test.7z" }] }),
      );
    }
    return Buffer.from("");
  });

  for (const fileSize of [0, 1, 120 * 1024 * 1024]) {
    calls.length = 0;
    size = fileSize;
    assert.equal(uploadToRemote("test.7z", "test").ok, true);
    assert.deepEqual(calls, [
      { command: "ls", timeout: LIGHT_TIMEOUT, killSignal: "SIGKILL" },
      { command: "rm", timeout: LIGHT_TIMEOUT, killSignal: "SIGKILL" },
      { command: "upload", timeout: undefined, killSignal: "SIGKILL" },
    ]);
  }
  assert.equal(LIGHT_TIMEOUT, 30_000);
});

test("does not skip large uploads based on GitHub Actions uptime", (t) => {
  const remoteEnabled = config.REMOTE_ENABLE;
  const githubActions = config.GITHUB_ACTIONS;
  config.REMOTE_ENABLE = true;
  config.GITHUB_ACTIONS = true;
  t.after(() => {
    config.REMOTE_ENABLE = remoteEnabled;
    config.GITHUB_ACTIONS = githubActions;
  });

  t.mock.method(fs, "statSync", () => ({
    size: 400 * 1024 * 1024,
    isFile: () => true,
  }));
  t.mock.method(process, "uptime", () => 6 * 60 * 60 - 60);
  t.mock.method(platform, "where", () => new Ok("cloud139"));
  const commands: string[] = [];
  t.mock.method(cp, "execFileSync", (_command: string, args: string[]) => {
    commands.push(args[0] === "--format" ? args[2] : args[0]);
    if (args[0] === "ls") {
      fs.writeFileSync(args[3], JSON.stringify({ items: [] }));
    }
    return Buffer.alloc(0);
  });

  assert.ok(uploadToRemote("large.7z", "test").ok);
  assert.deepEqual(commands, ["ls", "upload"]);
});

test("rejects invalid local files before accessing the remote", (t) => {
  const remoteEnabled = config.REMOTE_ENABLE;
  config.REMOTE_ENABLE = true;
  t.after(() => {
    config.REMOTE_ENABLE = remoteEnabled;
  });
  const stat = t.mock.method(fs, "statSync", () => ({ isFile: () => false }));
  stat.mock.mockImplementationOnce(() => {
    throw new Error("file not found");
  });
  const exec = t.mock.method(cp, "execFileSync", () => Buffer.alloc(0));
  t.mock.method(platform, "where", () => new Ok("cloud139"));

  const missingFile = uploadToRemote("missing.7z", "test");
  assert.ok(missingFile.err);
  assert.match(missingFile.val, /cannot stat .*missing\.7z.*file not found/);

  const directory = uploadToRemote("directory", "test");
  assert.ok(directory.err);
  assert.match(directory.val, /directory is not a regular file/);
  assert.equal(exec.mock.callCount(), 0);
});

test("reports cloud139 upload timeouts using NDJSON snapshots", (t) => {
  const remoteEnabled = config.REMOTE_ENABLE;
  config.REMOTE_ENABLE = true;
  t.after(() => {
    config.REMOTE_ENABLE = remoteEnabled;
  });
  t.mock.method(fs, "statSync", () => ({
    size: 4 * 1024 * 1024,
    isFile: () => true,
  }));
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
      stdout: Buffer.from(
        [
          snapshot,
          JSON.stringify({
            ...header,
            event: "command_finished",
            error_code: "timeout",
          }),
          '{"event":',
        ].join("\n"),
      ),
      elapsed: 40_000,
      expected: /timed out after 40\.0 s .*reported by cloud139/,
      progress,
    },
    {
      stdout: Buffer.from(
        JSON.stringify({
          ...header,
          event: "command_finished",
          error_code: "timeout",
        }),
      ),
      elapsed: 40_000,
      expected: /reported by cloud139; progress and average speed unavailable/,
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
