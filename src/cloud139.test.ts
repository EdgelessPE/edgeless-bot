import assert from "node:assert/strict";
import cp from "node:child_process";
import fs from "node:fs";
import test from "node:test";
import { uploadToRemote } from "./cloud139";
import { config } from "./config";
import { LIGHT_TIMEOUT } from "./const";
import * as platform from "./platform";
import { Ok } from "ts-results";

test("sets each upload timeout from the file size and keeps metadata timeouts", (t) => {
  const remoteEnabled = config.REMOTE_ENABLE;
  config.REMOTE_ENABLE = true;
  t.after(() => {
    config.REMOTE_ENABLE = remoteEnabled;
  });

  let size = 0;
  const calls: { command: string; timeout: number; killSignal: string }[] = [];
  t.mock.method(fs, "statSync", () => ({ size, isFile: () => true }));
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

  for (const example of [
    { size: 0, timeout: 120_000 },
    { size: 1, timeout: 120_001 },
    { size: 120 * 1024 * 1024, timeout: 12_408_000 },
  ]) {
    calls.length = 0;
    size = example.size;
    assert.equal(uploadToRemote("test.7z", "test").ok, true);
    assert.deepEqual(calls, [
      { command: "ls", timeout: LIGHT_TIMEOUT, killSignal: "SIGKILL" },
      { command: "rm", timeout: LIGHT_TIMEOUT, killSignal: "SIGKILL" },
      { command: "upload", timeout: example.timeout, killSignal: "SIGKILL" },
    ]);
  }
  assert.equal(LIGHT_TIMEOUT, 30_000);
});

test("checks the GitHub Actions runtime budget before each upload", (t) => {
  const remoteEnabled = config.REMOTE_ENABLE;
  const githubActions = config.GITHUB_ACTIONS;
  config.REMOTE_ENABLE = true;
  config.GITHUB_ACTIONS = true;
  t.after(() => {
    config.REMOTE_ENABLE = remoteEnabled;
    config.GITHUB_ACTIONS = githubActions;
  });

  const sizeAtLimit = 10 * 1024;
  let size = sizeAtLimit + 1;
  t.mock.method(fs, "statSync", () => ({ size, isFile: () => true }));
  t.mock.method(process, "uptime", () => 6 * 60 * 60 - 121);
  t.mock.method(platform, "where", () => new Ok("cloud139"));
  const commands: string[] = [];
  t.mock.method(cp, "execFileSync", (_command: string, args: string[]) => {
    commands.push(args[0] === "--format" ? args[2] : args[0]);
    if (args[0] === "ls") {
      fs.writeFileSync(args[3], JSON.stringify({ items: [] }));
    }
    return Buffer.alloc(0);
  });

  const skipped = uploadToRemote("large.7z", "test");
  assert.ok(skipped.err);
  assert.match(skipped.val, /Upload skipped .*6-hour GitHub Actions limit/);
  assert.deepEqual(commands, []);

  size = sizeAtLimit;
  assert.ok(uploadToRemote("small.7z", "test").ok);
  assert.deepEqual(commands, ["ls", "upload"]);

  commands.length = 0;
  config.GITHUB_ACTIONS = false;
  size = sizeAtLimit + 1;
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
      code: "ETIMEDOUT",
      stdout: Buffer.from(`${snapshot}\n{"event":`),
      elapsed: 529_600,
      expected: /timed out after 8\.8 min .*bot deadline 8\.8 min/,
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
      expected: /timed out after 40\.0 s .*reported by cloud139/,
      progress,
    },
    {
      code: "ETIMEDOUT",
      elapsed: 529_600,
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
