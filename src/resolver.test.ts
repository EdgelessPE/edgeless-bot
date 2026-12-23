import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { Ok } from "ts-results";
import { WorkerDataResolver } from "./class";
import { config } from "./config";
import { piscina } from "./piscina";
import resolver from "./resolver";

const params = {
  taskName: "QQ",
  downloadLink: "https://api.github.com/repos/example/app/releases",
  fileMatchRegex: "\\.exe$",
  cd: ["release"],
  password: "example",
  scraper_temp: { channel: "stable" },
};

test("External selects the task script even when the URL matches a template", async (t) => {
  const directLink = "https://example.org/app.exe";
  const run = t.mock.method(
    piscina,
    "run",
    async (worker: WorkerDataResolver) => {
      assert.equal(
        worker.scriptPath,
        path.resolve(
          __dirname,
          "..",
          config.DIR_TASKS,
          params.taskName,
          "resolver.js",
        ),
      );
      assert.equal(worker.url, params.downloadLink);
      assert.equal(worker.fileMatchRegex, params.fileMatchRegex);
      assert.deepEqual(worker.cd, params.cd);
      assert.equal(worker.password, params.password);
      assert.deepEqual(worker.scraper_temp, params.scraper_temp);
      return new Ok({ directLink });
    },
  );

  const result = await resolver(params, "External");
  assert.equal(run.mock.callCount(), 1);
  assert.deepEqual(result.unwrap(), { directLink });
});

test("External fails when the task has no resolver script", async () => {
  const result = await resolver(
    { ...params, taskName: "missing-task" },
    "External",
  );
  assert.ok(result.err);
  assert.match(result.val, /missing-task[/\\]resolver\.js/);
});

test("automatic and explicit template selection use the shared resolver", async (t) => {
  const run = t.mock.method(
    piscina,
    "run",
    async (worker: WorkerDataResolver) => {
      assert.equal(
        worker.scriptPath,
        path.resolve(
          __dirname,
          "..",
          "templates",
          "resolvers",
          "GitHub_Release.js",
        ),
      );
      return new Ok({ directLink: worker.url });
    },
  );

  await resolver(params);
  await resolver(
    { ...params, downloadLink: "https://example.org" },
    "GitHub_Release",
  );
  assert.equal(run.mock.callCount(), 2);
});

test("None and unmatched links bypass the resolver worker", async () => {
  const downloadLink = "https://example.org/app.exe";
  assert.deepEqual((await resolver(params, "None")).unwrap(), {
    directLink: params.downloadLink,
  });
  assert.deepEqual((await resolver({ ...params, downloadLink })).unwrap(), {
    directLink: downloadLink,
  });
});
