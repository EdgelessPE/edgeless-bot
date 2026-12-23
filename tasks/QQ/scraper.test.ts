import assert from "node:assert/strict";
import test from "node:test";
import { parseQQConfig, parseSignedUrl } from "./scraper";

const downloadLink =
  "https://qqdl.gtimg.cn/qqfile/QQNTV2/9.9.38/release/4bf75e37/QQ_9.9.38_261216_x64_01.exe";

test("QQ NT selects Windows x64 and keeps the build number", () => {
  assert.deepEqual(
    parseQQConfig({
      Windows: {
        version: "9.9.38",
        downloadUrl: "https://qqdl.gtimg.cn/qqfile/qq/PCQQ/QQ9.7.25.29417.exe",
        ntDownloadUrl: downloadLink.replace("x64", "x86"),
        ntDownloadX64Url: downloadLink,
      },
    }),
    { version: "9.9.38.261216", downloadLink },
  );
});

test("QQ NT rejects missing, mismatched or non-x64 releases", () => {
  for (const Windows of [
    { version: "9.9.38", downloadUrl: downloadLink },
    { version: "9.9.39", ntDownloadX64Url: downloadLink },
    {
      version: "9.9.38",
      ntDownloadX64Url: downloadLink.replace("x64", "arm64"),
    },
  ]) {
    assert.throws(() => parseQQConfig({ Windows }), /Invalid QQ NT/);
  }
});

const url = `${downloadLink}?sign=example&t=1797992756`;

test("QQ NT preserves the signed URL returned by GetSign", () => {
  assert.equal(
    parseSignedUrl(downloadLink, { retcode: 0, data: { url } }),
    url,
  );
});

test("QQ NT rejects API errors, changed installers and incomplete signatures", () => {
  for (const response of [
    { retcode: 1, data: { url } },
    { retcode: 0, data: { url: url.replace("x64", "x86") } },
    { retcode: 0, data: { url: `${downloadLink}?t=1797992756` } },
    { retcode: 0, data: { url: `${downloadLink}?sign=example` } },
  ]) {
    assert.throws(() => parseSignedUrl(downloadLink, response), /QQ NT/);
  }
});
