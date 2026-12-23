import { Err, Ok, Result } from "ts-results";
import { ScraperReturned } from "../../src/class";
import { robustGet } from "../../src/network";

const PC_CONFIG =
  "https://qq-web.cdn-go.cn/im.qq.com_new/latest/rainbow/pcConfig.json";

interface QQConfig {
  Windows?: { version?: string; ntDownloadX64Url?: string };
}

export function parseQQConfig(payload: unknown): ScraperReturned {
  const windows = (payload as QQConfig | null)?.Windows;
  const downloadLink = windows?.ntDownloadX64Url;
  // 保留 Scoop 使用的四段版本号，最后一段来自安装包构建号
  const match =
    typeof downloadLink === "string" &&
    downloadLink.match(
      /^https:\/\/qqdl\.gtimg\.cn\/qqfile\/QQNTV2\/.+\/QQ_(\d+\.\d+\.\d+)_(\d+)_x64(?:_\d+)?\.exe$/,
    );
  if (!downloadLink || !match || match[1] !== windows?.version) {
    throw new Error("Invalid QQ NT Windows x64 release");
  }
  return { version: `${match[1]}.${match[2]}`, downloadLink };
}

export default async function (): Promise<Result<ScraperReturned, string>> {
  const response = await robustGet(PC_CONFIG, { responseType: "json" });
  if (response.err) return response;

  try {
    return new Ok(parseQQConfig(response.val));
  } catch (error) {
    return new Err(`Error:${(error as Error).message}`);
  }
}
