import axios from "axios";
import { Err, Ok, Result } from "ts-results";
import { ResolverParameters, ResolverReturned } from "../../src/class";
import { getRequestConfig } from "../../src/network";

const SIGN_API =
  "https://im.qq.com/http2rpc/gotrpc/noauth/trpc.qqntv2.urlsign.UrlSign/GetSign";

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

export default async function ({
  downloadLink,
}: ResolverParameters): Promise<Result<ResolverReturned, string>> {
  // 在实际下载前申请短期签名，避免排队时过期
  try {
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
    return new Ok({ directLink: parseSignedUrl(downloadLink, data) });
  } catch (error) {
    return new Err(
      `Error:Failed to sign QQ NT download: ${(error as Error).message}`,
    );
  }
}
