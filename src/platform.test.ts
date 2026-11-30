import assert from "node:assert/strict";
import cp from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { getRequiredCommands, normalizeTaskPath, where } from "./platform";

test("prefers the project's 7zz over 7z on PATH", (t): void => {
  const executable = process.platform === "win32" ? "7zz.exe" : "7zz";
  const local7zip = path.resolve("bin", executable);
  t.mock.method(cp, "execFileSync", (_command: string, args: string[]) => {
    if (args[0] === "7z") return Buffer.alloc(0);
    throw new Error("Command not found on PATH");
  });
  t.mock.method(
    fs,
    "existsSync",
    (candidate: fs.PathLike) => path.resolve(String(candidate)) === local7zip,
  );
  assert.equal(where("p7zip").unwrap(), local7zip);
});

test("normalizes every Windows task path separator", (): void => {
  assert.equal(
    normalizeTaskPath("App\\Chrome-bin\\chrome.exe"),
    ["App", "Chrome-bin", "chrome.exe"].join(path.sep),
  );
});

test("keeps relative task paths relative", (): void => {
  assert.equal(
    path.isAbsolute(normalizeTaskPath("\\KeqingNiuza\\app.exe")),
    false,
  );
});

test("normalizes POSIX task paths on every host", (): void => {
  assert.equal(
    normalizeTaskPath("App/Chrome-bin/chrome.exe"),
    ["App", "Chrome-bin", "chrome.exe"].join(path.sep),
  );
});

test("requires innoextract on every non-Windows platform", (): void => {
  assert.equal(
    getRequiredCommands("Windows", false).includes("innoextract"),
    false,
  );
  assert.equal(
    getRequiredCommands("Linux", false).includes("innoextract"),
    true,
  );
  assert.equal(
    getRequiredCommands("MacOS", false).includes("innoextract"),
    true,
  );
  assert.equal(
    getRequiredCommands("Other", false).includes("innoextract"),
    true,
  );
});

test("requires remote commands only when remote storage is enabled", (): void => {
  const localCommands = getRequiredCommands("Linux", false);
  const remoteCommands = getRequiredCommands("Linux", true);

  assert.equal(localCommands.includes("rclone"), false);
  assert.equal(localCommands.includes("cloud139"), false);
  assert.equal(remoteCommands.includes("rclone"), true);
  assert.equal(remoteCommands.includes("cloud139"), true);
});

test("requires the bundled Rust PE resource reader on Linux", (): void => {
  assert.equal(
    getRequiredCommands("Windows", false).includes("peversion"),
    false,
  );
  assert.equal(getRequiredCommands("Linux", false).includes("peversion"), true);
  assert.equal(
    getRequiredCommands("MacOS", false).includes("peversion"),
    false,
  );
});
