import axios from "axios";
import { Err, Ok, Result } from "ts-results";
import { ScraperReturned } from "../../src/class";
import { getRequestConfig, robustGet } from "../../src/network";

const PC_CONFIG =
  "https://qq-web.cdn-go.cn/im.qq.com_new/latest/rainbow/pcConfig.json";

const SIGN_API =
  "https://im.qq.com/http2rpc/gotrpc/noauth/trpc.qqntv2.urlsign.UrlSign/GetSign";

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

interface SignResponse {
  retcode?: number;
  data?: { url?: string };
}

export function parseSignedUrl(url: string, response: SignResponse): string {
  const signed = response?.data?.url;
  if (response?.retcode !== 0 || !signed || !signed.startsWith(`${url}?`)) {
    throw new Error("Invalid QQ NT signing response");
  }
  const params = new URL(signed).searchParams;
  if (!params.get("sign") || !params.get("t")) {
    throw new Error("Missing QQ NT signature parameters");
  }
  return signed;
}

export default async function (): Promise<Result<ScraperReturned, string>> {
  const response = await robustGet(PC_CONFIG, { responseType: "json" });
  if (response.err) return response;

  try {
    const { version, downloadLink } = parseQQConfig(response.val);
    const { data } = await axios.post<SignResponse>(
      SIGN_API,
      { url: downloadLink },
      getRequestConfig({
        timeout: 10000,
        headers: {
          "x-oidb": JSON.stringify({
            uint32_command: "0x9b8e",
            uint32_service_type: 1,
          }),
        },
      }),
    );
    return new Ok({
      version,
      downloadLink: parseSignedUrl(downloadLink, data),
    });
  } catch (error) {
    return new Err(`Error:${(error as Error).message}`);
  }
}
