import assert from "node:assert/strict";
import test from "node:test";
import { parseSignedUrl } from "./resolver";

const downloadLink =
  "https://qqdl.gtimg.cn/qqfile/QQNTV2/9.9.38/release/4bf75e37/QQ_9.9.38_261216_x64_01.exe";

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
