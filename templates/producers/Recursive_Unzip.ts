import { ProducerParameters, ProducerReturned } from "../../src/class";
import fs from "fs";
import { Err, Ok, Result } from "ts-results";
import path from "path";
import { log, sleep, writeGBK } from "../../src/utils";
import { release } from "../../src/p7zip";
import { normalizeInnoOutputPath, releaseInno } from "../../src/inno";
import os from "os";
import cp from "child_process";
import { getOS, normalizeTaskPath } from "../../src/platform";

import shell from "shelljs";

interface RequiredObject {
  recursiveUnzipList: Array<string>;
  stopWhenSourceFound?: boolean;
  sourceFile: string;
  shortcutName: string;
  innoSetup?: boolean;
  launchArg?: string;
  noDesktop?: boolean;
  addStartMenu?: boolean;
  addPath?: boolean;
  addMachinePath?: boolean;
  addAppPath?: boolean;
  addMachineAppPath?: boolean;
  innoSetupRename?: Record<string, string>;
}

function matchFile(cwd: string, regex: string): Result<string, string> {
  const dir = fs.readdirSync(cwd),
    r = new RegExp(regex.slice(1, -1));
  let m = undefined;
  for (const name of dir) {
    if (name.match(r) != null) {
      m = name;
      break;
    }
  }
  if (m == undefined) {
    return new Err("");
  } else {
    return new Ok(m);
  }
}

export default async function (
  p: ProducerParameters,
): Promise<Result<ProducerReturned, string>> {
  // 递归解压
  let cwd = p.workshop,
    level = 1,
    success = true,
    reason = "",
    m,
    file: string;
  const obj = p.requiredObject as RequiredObject;
  for (const reg of [p.downloadedFile].concat(obj.recursiveUnzipList)) {
    // 校验文件是否存在
    if (reg[0] == "/") {
      m = matchFile(cwd, reg);
      if (m.err) {
        if (level == 1) {
          log(
            `Error:Check if you are trying to match the download file with the first regex in recursiveUnzipList.If so, remove it.`,
          );
        }
        reason = `Error:Can't find file matching ${reg} at ${cwd} during the ${level}th recursion`;
        success = false;
        break;
      }
      file = m.val;
    } else {
      file = normalizeTaskPath(
        obj.innoSetup ? normalizeInnoOutputPath(reg, getOS()) : reg,
      );
    }
    // 判断是文件夹还是文件
    if (fs.statSync(path.join(cwd, file)).isDirectory()) {
      cwd = `${cwd}/${file}`;
    } else {
      // 尝试解压
      if (obj.innoSetup) {
        success = await releaseInno(file, level.toString(), true, cwd);
      } else {
        success = await release(file, level.toString(), true, cwd);
      }
      if (!success) {
        reason = `Error:Can't unzip file ${file} at ${cwd} during the ${level} recursion`;
        success = false;
        break;
      }
      // 准备下次递归
      cwd = path.join(cwd, level.toString());
      level++;
      if (
        obj.stopWhenSourceFound &&
        !obj.sourceFile.startsWith("/") &&
        fs
          .statSync(path.join(cwd, normalizeTaskPath(obj.sourceFile)), {
            throwIfNoEntry: false,
          })
          ?.isFile()
      ) {
        break;
      }
    }
  }
  if (!success) {
    return new Err(reason);
  }
  // 处理正则表达式的sourceFile
  if (obj.sourceFile[0] == "/") {
    // 读取当前目录，匹配对应的文件
    const list = fs.readdirSync(cwd);
    const regexp = new RegExp(obj.sourceFile.slice(1, -1));
    const matchRes = list.find((file) => {
      return regexp.test(file);
    });
    if (matchRes == undefined) {
      return new Err(
        `Error:Can't match source file with regex ${obj.sourceFile} in ${cwd}`,
      );
    } else {
      log(`Info:Matched source file : ${matchRes}`);
      obj.sourceFile = matchRes;
    }
  } else {
    obj.sourceFile = normalizeTaskPath(obj.sourceFile);
  }
  // 重命名Inno Setup代码常量文件
  if (obj.innoSetupRename && cwd) {
    for (const [from, to] of Object.entries(obj.innoSetupRename)) {
      const normalizedFrom = normalizeTaskPath(
        obj.innoSetup ? normalizeInnoOutputPath(from, getOS()) : from,
      );
      const normalizedTo = normalizeTaskPath(to);
      const fromPath = path.join(cwd, normalizedFrom);
      const toPath = path.join(cwd, normalizedTo);
      if (fs.existsSync(fromPath)) {
        fs.renameSync(fromPath, toPath);
        log(`Info:Renamed ${from} to ${to}`);
        if (obj.sourceFile === normalizedFrom) {
          obj.sourceFile = normalizedTo;
        }
      }
    }
  }
  // 确认是否存在目标文件
  if (!fs.existsSync(path.join(cwd, obj.sourceFile))) {
    return new Err(`Error:Can't find source file ${obj.sourceFile} in ${cwd}`);
  }
  // 重命名并生成外置批处理
  const final = path.join(p.workshop, "_ready");
  shell.mkdir(final);
  shell.mv(cwd, path.join(final, p.taskName));
  if (!fs.existsSync(path.join(final, p.taskName, obj.sourceFile))) {
    if (os.platform() == "win32") {
      log(
        `Info:Try to fix move with command : ` +
          `move /y "${cwd}" "${path.join(final, p.taskName)}"`,
      );
      await sleep(3000);
      cp.execFileSync(
        "cmd",
        ["/c", "move", "/y", cwd, path.join(final, p.taskName)],
        { cwd: p.workshop },
      );
    } else log(`Error:Can't move ${cwd} to ${path.join(final, p.taskName)}`);
  }
  let wcsScript: string = `// Auto produced by Edgeless Bot - Recursive_Unzip
// taskName: ${p.taskName}
// version: ${p.version}
// category: ${p.category}
// author: ${p.author}
  `;
  const sourceFileForWcs = obj.sourceFile.split(path.sep).join("\\");
  const sourceDirectoryForWcs = path.win32.dirname(sourceFileForWcs);
  const executableDirectory = `%ProgramFiles%\\Edgeless\\${p.taskName}${
    sourceDirectoryForWcs === "." ? "" : `\\${sourceDirectoryForWcs}`
  }`;
  if (!obj.noDesktop) {
    wcsScript += `
LINK X:\\Users\\Default\\Desktop\\${
      obj.shortcutName
    },%ProgramFiles%\\Edgeless\\${p.taskName}\\${sourceFileForWcs}${
      obj.launchArg ? `,${obj.launchArg}` : ""
    }
`;
  }
  if (obj.addStartMenu) {
    wcsScript += `
LINK X:\\Users\\Default\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\${
      p.category
    }\\${obj.shortcutName},%ProgramFiles%\\Edgeless\\${
      p.taskName
    }\\${sourceFileForWcs}${obj.launchArg ? `,${obj.launchArg}` : ""}
`;
  }
  if (obj.addPath) {
    wcsScript += `
REGI HKCU\\Environment\\\\Path,UserPath
ENVI #Path=%UserPath%;${executableDirectory}
`;
  }
  if (obj.addMachinePath) {
    wcsScript += `
REGI HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment\\\\Path,MachinePath
ENVI $Path=%MachinePath%;${executableDirectory}
`;
  }
  if (obj.addAppPath) {
    wcsScript += `
REGI $HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${sourceFileForWcs}\\\\=%ProgramFiles%\\Edgeless\\${p.taskName}\\${sourceFileForWcs}
`;
  }
  if (obj.addMachineAppPath) {
    wcsScript += `
REGI $HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${sourceFileForWcs}\\\\=%ProgramFiles%\\Edgeless\\${p.taskName}\\${sourceFileForWcs}
`;
  }

  writeGBK(path.join(final, `${p.taskName}.wcs`), wcsScript);
  // 自检
  const exist = function (p: string): boolean {
    return fs.existsSync(path.join(final, p));
  };
  if (exist(`${p.taskName}.wcs`) && exist(`${p.taskName}/${obj.sourceFile}`)) {
    return new Ok({
      readyRelativePath: "_ready",
    });
  } else {
    return new Err(
      "Error:Recursive_Unzip self check failed due to file missing in ready folder",
    );
  }
}
