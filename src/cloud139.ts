import { getSizeString, getTimeString, log } from "./utils";
import cp from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { Err, Ok, Result } from "ts-results";
import { config } from "./config";
import { LIGHT_TIMEOUT } from "./const";
import { where } from "./platform";

const GITHUB_ACTIONS_RUNTIME_LIMIT_HOURS = 6;
const MIN_UPLOAD_BYTES_PER_SECOND = 25 * 1024;
const UPLOAD_OVERHEAD_MS = 2 * 60_000;
const metadataOptions = {
  timeout: LIGHT_TIMEOUT,
  killSignal: "SIGKILL",
} as const;
const uploadOptions = {
  killSignal: metadataOptions.killSignal,
  maxBuffer: 16 * 1024 * 1024,
};

interface UploadProgress {
  bytes_processed: number;
  bytes_confirmed: number;
  total_bytes: number | null;
  average_bytes_per_sec: number | null;
}

function readUploadEvents(output: string): {
  progress?: UploadProgress;
  timedOut: boolean;
} {
  let progress: UploadProgress | undefined;
  let timedOut = false;
  for (const line of output.split("\n")) {
    if (line.length === 0) continue;
    try {
      const event = JSON.parse(line);
      if (event?.schema_version !== 1 || event.command !== "upload") continue;
      if (event.event === "command_finished") {
        timedOut = event.error_code === "timeout";
      } else if (
        (event.event === "transfer_progress" ||
          event.event === "transfer_finished") &&
        isByteCount(event.bytes_processed) &&
        isByteCount(event.bytes_confirmed) &&
        (event.total_bytes === null || isByteCount(event.total_bytes)) &&
        (event.average_bytes_per_sec === null ||
          isByteCount(event.average_bytes_per_sec))
      ) {
        progress = event;
      }
    } catch {
      // 上传进程可能在写完最后一条记录前被终止。
    }
  }
  return { progress, timedOut };
}

function isByteCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function describeUploadProgress(progress?: UploadProgress): string {
  if (!progress) return "progress and average speed unavailable";
  const processed = getSizeString(progress.bytes_processed);
  const confirmed = getSizeString(progress.bytes_confirmed);
  const total = progress.total_bytes;
  const progressText =
    total !== null && total > 0
      ? `${((progress.bytes_processed / total) * 100).toFixed(
          1,
        )}% (${processed}/${getSizeString(total)} processed)`
      : `${processed} processed`;
  const speed = progress.average_bytes_per_sec;
  return `${progressText}, ${confirmed} confirmed, average speed ${
    speed === null ? "unavailable" : `${getSizeString(speed)}/s`
  }`;
}

function uploadToRemote(
  fileName: string,
  category: string,
): Result<void, string> {
  if (config.REMOTE_ENABLE) {
    const localPath = `${config.DIR_BUILDS}/${category}/${fileName}`;
    const remotePath = `${config.REMOTE_PATH}/${category}`;
    const uploadError = "Error:Can't upload target file";

    let fileSize: number;
    try {
      const file = fs.statSync(localPath);
      if (!file.isFile()) {
        return new Err(`${uploadError}, ${localPath} is not a regular file`);
      }
      fileSize = file.size;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return new Err(`${uploadError}, cannot stat ${localPath} (${detail})`);
    }

    // 给上传初始化、哈希计算和云端提交预留时间。
    const timeout =
      Math.ceil((fileSize * 1000) / MIN_UPLOAD_BYTES_PER_SECOND) +
      UPLOAD_OVERHEAD_MS;
    if (
      config.GITHUB_ACTIONS &&
      process.uptime() * 1000 + timeout >
        GITHUB_ACTIONS_RUNTIME_LIMIT_HOURS * 60 * 60 * 1000
    ) {
      return new Err(
        `Error:Upload skipped because the bot runtime plus the ${getTimeString(
          timeout,
        )} upload timeout would exceed the ${GITHUB_ACTIONS_RUNTIME_LIMIT_HOURS}-hour GitHub Actions limit`,
      );
    }
    log(
      `Info:Uploading ${fileName} (${getSizeString(
        fileSize,
      )}, timeout ${getTimeString(timeout)})`,
    );
    if (!deleteFromRemote(fileName, category, true)) {
      return new Err(uploadError);
    }

    const startTime = performance.now();
    try {
      cp.execFileSync(
        where("cloud139").unwrap(),
        ["--format", "ndjson", "upload", localPath, remotePath],
        { ...uploadOptions, timeout },
      );
    } catch (err) {
      const elapsedMs = performance.now() - startTime;
      const error = err as NodeJS.ErrnoException & {
        stdout?: Buffer;
        stderr?: Buffer;
      };
      const stderr = error.stderr?.toString() ?? "";
      const events = readUploadEvents(error.stdout?.toString() ?? "");
      console.log(stderr.trim() || error.message);
      let message = uploadError;
      if (error.code === "ETIMEDOUT" || events.timedOut) {
        const progress = describeUploadProgress(events.progress);
        const source =
          error.code === "ETIMEDOUT"
            ? `bot deadline ${getTimeString(timeout)}`
            : "reported by cloud139";
        message += `, upload timed out after ${getTimeString(
          elapsedMs,
        )} (${progress}, ${source})`;
      }
      log(`Info:Cost ${getTimeString(elapsedMs)} before error occurred`);
      log("Info:Trying to delete broken uploaded file");
      if (!deleteFromRemote(fileName, category, true)) {
        log("Warning:Fail to delete broken uploaded file");
      } else {
        log("Info:Deleted broken uploaded file");
      }

      return new Err(message);
    }
    log(
      `Info:Uploaded successfully, cost ${getTimeString(
        performance.now() - startTime,
      )}`,
    );
  } else {
    log("Warning:Remote disabled, skip upload to remote");
  }

  return Ok.EMPTY;
}

function deleteFromRemote(
  fileName: string,
  category: string,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _ignoreNotExist?: boolean,
): boolean {
  if (config.REMOTE_ENABLE) {
    const remotePath = `${config.REMOTE_PATH}/${category}/${fileName}`;
    const tempJsonFile = path.join(
      os.tmpdir(),
      `cloud139_ls_${Date.now()}.json`,
    );

    try {
      cp.execFileSync(
        where("cloud139").unwrap(),
        ["ls", `${config.REMOTE_PATH}/${category}`, "-o", tempJsonFile],
        metadataOptions,
      );
    } catch (err: any) {
      console.log(err?.output?.toString() || err);
      log(
        `Error:Can't list cloud139 directory ${config.REMOTE_PATH}/${category}`,
      );
      return false;
    }

    let fileExists = false;
    try {
      const content = fs.readFileSync(tempJsonFile, "utf-8");
      const data: {
        path: string;
        page: number;
        page_size: number;
        total: number;
        items: {
          name: string;
          type: string;
          size: number;
          modified: string;
        }[];
      } = JSON.parse(content);
      fileExists = data.items.some((f) => f.name === fileName);
    } catch {
      fileExists = false;
    } finally {
      if (fs.existsSync(tempJsonFile)) {
        fs.unlinkSync(tempJsonFile);
      }
    }

    if (!fileExists) {
      log(
        `Warning:Remote not exist file : ${config.REMOTE_NAME}:${config.REMOTE_PATH}/${category}/${fileName} ,ignore delete`,
      );
      return true;
    }

    try {
      log(`Info:Removing ${remotePath}`);
      cp.execFileSync(
        where("cloud139").unwrap(),
        ["rm", remotePath, "--yes"],
        metadataOptions,
      );
    } catch (err: any) {
      console.log(err?.output?.toString() || err);
      return false;
    }

    log("Info:Removed successfully");
  } else {
    log("Warning:Remote disabled, skip delete from remote");
  }

  return true;
}

export { uploadToRemote, deleteFromRemote };
