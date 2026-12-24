import type { AddressInfo } from "node:net";
import assert from "node:assert/strict";
import {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { SavedIssue } from "../src/storage.ts";
import {
  createMiddleware,
  createNodeMiddleware,
  createTracker,
} from "../src/node.ts";
import { privateSourceMaps } from "../src/vite.ts";

const report = {
  format: 1,
  app: "shop",
  platform: "browser",
  version: "1",
  type: "Error",
  message: "x",
  stack: [],
  at: "",
  count: 1,
};

function createFakeTracker() {
  const saved: Array<string> = [];
  return {
    saved,
    tracker: createTracker({
      app: "shop",
      version: "1",
      secret: "s",
      storage: {
        registerVersion: async () => {},
        maintain: async () => {},
        save: async ({ issues }): Promise<Array<SavedIssue>> => {
          saved.push(
            ...issues.map(
              ({ message, visitors }) => `${message} ${visitors.length}`,
            ),
          );
          return [];
        },
      },
    }),
  };
}

test("plain Node.js servers and Express", async () => {
  const { tracker, saved } = createFakeTracker();
  const middleware = createNodeMiddleware(tracker);
  const server = createServer((request, response) =>
    middleware(request, response, () => response.end("page")),
  );
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const url = `http://localhost:${(server.address() as AddressInfo).port}`;
  assert.equal(await (await fetch(`${url}/`)).text(), "page");
  assert.equal((await fetch(`${url}/__errors`)).status, 405);
  assert.equal(
    (
      await fetch(`${url}/__errors`, {
        method: "POST",
        body: JSON.stringify(report),
      })
    ).status,
    204,
  );
  assert.equal(
    (
      await fetch(`${url}/__errors`, {
        method: "POST",
        body: "x".repeat(100_000),
      })
    ).status,
    400,
  );
  await tracker.close();
  server.close();
  server.closeAllConnections();
  assert.deepEqual(saved, ["x 1"]);
});

test("fetch-style middleware, as in Solid's start mode and Hono", async () => {
  const { tracker, saved } = createFakeTracker();
  const middleware = createMiddleware(tracker, { getAddress: () => "1.1.1.1" });
  assert.equal(
    await (
      await middleware(
        new Request("https://x.example/"),
        () => new Response("page"),
      )
    ).text(),
    "page",
  );
  const response = await middleware(
    new Request("https://x.example/__errors", {
      method: "POST",
      body: JSON.stringify(report),
    }),
    () => new Response("page"),
  );
  assert.equal(response.status, 204);
  await tracker.close();
  assert.deepEqual(saved, ["x 1"]);
});

test("any Vite build keeps its source maps private", async () => {
  const { build } = await import("vite");
  const root = mkdtempSync(join(tmpdir(), "nazarbead-vite-"));
  mkdirSync(join(root, "src"));
  writeFileSync(
    join(root, "index.html"),
    '<script type="module" src="/src/main.js"></script>',
  );
  writeFileSync(join(root, "src/main.js"), "document.title = 'x';");
  await build({
    root,
    logLevel: "silent",
    configFile: false,
    plugins: [privateSourceMaps({ to: "maps" })],
  });
  assert.equal(globSync("dist/**/*.map", { cwd: root }).length, 0);
  assert.equal(globSync("maps/assets/*.map", { cwd: root }).length, 1);
  assert.ok(existsSync(join(root, "dist/index.html")));
});
