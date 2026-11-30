import os from "os";
import { Err, Ok, Result } from "ts-results";
import path from "path";
import fs from "fs";
import cp from "child_process";
import { config } from "./config";
import { log } from "./utils";
import { PROJECT_ROOT } from "./const";

type OS = "Windows" | "Linux" | "MacOS" | "Other";

function normalizeTaskPath(value: string): string {
  return value
    .replace(/^[\\/]+/, "")
    .split(/[\\/]+/)
    .join(path.sep);
}

export type Commands =
  | "p7zip"
  | "aria2c"
  | "rclone"
  | "pecmd"
  | "cloud189"
  | "cloud139"
  | "curl"
  | "innounp"
  | "innoextract"
  | "peversion";

const whereCache = new Map<Commands, Result<string, string>>();

function getOS(): OS {
  switch (os.platform()) {
    case "win32":
      return "Windows";
    case "linux":
      return "Linux";
    case "darwin":
      return "MacOS";
    default:
      return "Other";
  }
}

function getRequiredCommands(os: OS, remoteEnable: boolean): Commands[] {
  const commands: Commands[] = ["aria2c", "p7zip", "curl"];
  if (remoteEnable) {
    commands.push("rclone", "cloud139");
  }
  if (os !== "Windows") {
    commands.push("innoextract");
  }
  if (os === "Linux") {
    commands.push("peversion");
  }
  return commands;
}

// 查找程序位置
function where(command: Commands): Result<string, string> {
  const cached = whereCache.get(command);
  if (cached !== undefined) {
    return cached;
  }

  const cacheResult = (
    result: Result<string, string>,
  ): Result<string, string> => {
    whereCache.set(command, result);
    return result;
  };

  // 生成可能的位置
  let possibleCommands: Array<string> = [];
  let possiblePositions: Array<string> = [];
  switch (command) {
    case "p7zip":
      // 优先使用仍在维护的 7-Zip，旧版 p7zip 会丢失部分压缩格式兼容性
      possibleCommands = ["7zz", "7zzs", "7z", "p7zip", "7za"];
      possiblePositions = [
        ".",
        "./bin",
        "C:/Program Files/7-Zip",
        "C:/Program Files (x86)/7-Zip",
        "C:/Program Files/7-Zip-Zstandard",
        `${process.env.PROGRAMFILESW6432}/7-Zip`,
      ];
      break;
    case "aria2c":
      possibleCommands = ["aria2c"];
      possiblePositions = [
        "./aria2c",
        "./bin/aria2c",
        path.join(os.homedir(), "scoop/apps/aria2/current/aria2c"),
      ];
      break;
    case "rclone":
      possibleCommands = ["rclone"];
      possiblePositions = [
        "./rclone",
        "./bin/rclone",
        path.join(os.homedir(), "scoop/apps/rclone/current/rclone"),
      ];
      break;
    case "pecmd":
      possibleCommands = ["pecmd"];
      possiblePositions = ["./pecmd", "./bin/pecmd"];
      break;
    case "cloud189":
      possibleCommands = ["cloud189"];
      possiblePositions = ["./cloud189", "./bin/cloud189"];
      break;
    case "cloud139":
      possibleCommands = ["cloud139"];
      possiblePositions = ["./cloud139", "./bin/cloud139"];
      break;
    case "curl":
      possibleCommands = ["curl"];
      possiblePositions = ["./curl", "./bin/curl"];
      break;
    case "innounp":
      possibleCommands = ["innounp"];
      possiblePositions = [
        "./innounp",
        "./bin/innounp",
        path.join(os.homedir(), "scoop/apps/innounp/current/innounp"),
        path.join(os.homedir(), "scoop/apps/innounp-unicode/current/innounp"),
      ];
      break;
    case "innoextract":
      possibleCommands = ["innoextract"];
      possiblePositions = ["./innoextract", "./bin/innoextract"];
      break;
    case "peversion":
      possibleCommands = ["read-pe-version"];
      possiblePositions = ["./read-pe-version", "./bin/read-pe-version"];
      break;
    default:
      return cacheResult(
        new Err(`Error:Undefined command argument : ${command}`),
      );
  }
  // 查找可能的命令
  const isWindows = getOS() === "Windows";
  const testCmd = isWindows ? "where" : "which";
  // 查完当前命令的所有位置后，再尝试优先级更低的命令。
  for (const commandName of possibleCommands) {
    try {
      cp.execFileSync(testCmd, [commandName], { stdio: "ignore" });
      return cacheResult(new Ok(commandName));
    } catch {
      // PATH 中未找到，继续查找项目目录和平台安装位置。
    }
    const executable = isWindows ? `${commandName}.exe` : commandName;
    const candidates = [
      path.join(__dirname, executable),
      path.join(process.cwd(), executable),
      ...possiblePositions.map((position) => {
        if (possibleCommands.length > 1) return path.join(position, executable);
        return isWindows && !position.endsWith(".exe")
          ? `${position}.exe`
          : position;
      }),
    ];
    const found = candidates.find((candidate) => fs.existsSync(candidate));
    if (found !== undefined) {
      return cacheResult(new Ok(path.resolve(PROJECT_ROOT, found)));
    }
  }
  return cacheResult(new Err(`Error:Can't find command : ${command}`));
}

function ensurePlatform(alert = true): "Full" | "POSIX" | "Unavailable" {
  const os = getOS();
  const list = getRequiredCommands(os, config.REMOTE_ENABLE);
  let suc: "Full" | "POSIX" | "Unavailable" = "Full";
  for (const cmd of list) {
    if (where(cmd).err) {
      suc = "Unavailable";
      if (alert) log(`Error:Command ${cmd} not found`);
    }
  }
  if (suc == "Unavailable") return suc;

  // 如果是Windows检查pecmd
  if (os == "Windows") {
    if (where("pecmd").err) {
      suc = "POSIX";
      if (alert)
        log(
          `Warning:PECMD not found, use POSIX mode (tasks require Windows won't be executed)`,
        );
    }
  } else {
    suc = "POSIX";
    if (alert) {
      log(`Warning:Use POSIX mode, tasks require Windows won't be executed`);
    }
  }
  return suc;
}

export {
  getOS,
  where,
  OS,
  ensurePlatform,
  normalizeTaskPath,
  getRequiredCommands,
};
