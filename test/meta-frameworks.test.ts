import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Tracker } from "../src/node.ts";
import { withPrivateSourceMaps } from "../src/frameworks/next/config.ts";
import {
  createErrorsRoute,
  createRequestErrorHandler,
} from "../src/frameworks/next/server.ts";
import {
  captureLoaderErrors,
  createFunctionMiddleware,
  createRequestMiddleware,
  serverErrors,
} from "../src/frameworks/tanstack-start.ts";
import { createTranslator } from "../src/translate.ts";

function createFakeTracker() {
  const captured: Array<[unknown, string | undefined]> = [];
  const received: Array<string | undefined> = [];
  let flushes = 0;
  const tracker: Tracker = {
    capture: (error, details) => void captured.push([error, details?.path]),
    async receive(_request, context) {
      received.push(context?.address);
      return new Response(null, { status: 204 });
    },
    async flush() {
      flushes += 1;
    },
    close: async () => {},
    exitOnCrash: () => {},
  };
  return { tracker, captured, received, getFlushes: () => flushes };
}

test("Next.js: server errors are captured with their path, and a serverless function waits until they are saved", async () => {
  const { tracker, captured, received, getFlushes } = createFakeTracker();
  const waiting: Array<Promise<void>> = [];
  const waitUntil = (saving: Promise<void>) => void waiting.push(saving);
  const error = new Error("render");
  createRequestErrorHandler(tracker)(error, { path: "/cart" });
  assert.equal(getFlushes(), 0);
  createRequestErrorHandler(tracker, { waitUntil })(error, { path: "/cart" });
  assert.deepEqual(captured, [
    [error, "/cart"],
    [error, "/cart"],
  ]);

  const route = createErrorsRoute(tracker, {
    waitUntil,
    getAddress: () => "192.0.2.1",
  });
  const request = new Request("https://shop.example/api/errors", {
    method: "POST",
  });
  assert.equal((await route(request)).status, 204);
  assert.deepEqual(received, ["192.0.2.1"]);
  assert.equal(waiting.length, 2);
});

test("Next.js: maps move out of the public folder under their script's name, and Turbopack's format is understood", async () => {
  const root = mkdtempSync(join(tmpdir(), "nazarbead-next-"));
  const chunks = join(root, ".next", "static", "chunks");
  mkdirSync(chunks, { recursive: true });
  writeFileSync(
    join(chunks, "script.js"),
    "fail();\n//# sourceMappingURL=other%20name.js.map",
  );
  writeFileSync(
    join(chunks, "other name.js.map"),
    JSON.stringify({
      version: 3,
      sections: [
        {
          offset: { line: 0, column: 0 },
          map: {
            version: 3,
            names: [],
            sources: ["turbopack:///[project]/app/page.tsx"],
            mappings: "AAEA",
          },
        },
      ],
    }),
  );
  let hasRunOwnHook = false;
  const { compiler, productionBrowserSourceMaps } = withPrivateSourceMaps(
    {
      productionBrowserSourceMaps: false,
      compiler: {
        async runAfterProductionCompile(_build: object) {
          hasRunOwnHook = true;
        },
      },
    },
    { to: "maps" },
  );
  const translator = createTranslator(async () => null);
  try {
    await compiler.runAfterProductionCompile({
      projectDir: root,
      distDir: ".next",
    });
    assert.equal(hasRunOwnHook, true);
    assert.equal(productionBrowserSourceMaps, true);
    assert.deepEqual(readdirSync(chunks), ["script.js"]);
    assert.ok(existsSync(join(root, "maps/_next/static/chunks/script.js.map")));
    const { stack } = await translator.translate({
      type: "Error",
      isBrowser: true,
      mapsDirectory: join(root, "maps"),
      symbols: null,
      stack: [
        {
          file: "https://shop.example/_next/static/chunks/script.js",
          line: 1,
          column: 1,
        },
      ],
    });
    assert.deepEqual(stack, [
      { file: "app/page.tsx", line: 3, column: 1, own: true },
    ]);
  } finally {
    await translator.close();
    rmSync(root, { recursive: true });
  }
});

test("TanStack Start: routes, functions, and loaders are captured, but redirects and missing pages are not", async () => {
  const { tracker, captured, received } = createFakeTracker();
  const onRequest = createRequestMiddleware(tracker);
  const onFunction = createFunctionMiddleware(tracker);
  const request = new Request("https://shop.example/cart?x=1");
  const [route, action, loader] = ["route", "action", "loader"].map(
    (message) => new Error(message),
  );
  const fail = (error: unknown) => async () => {
    throw error;
  };

  await assert.rejects(onRequest({ request, next: fail(route) }), route);
  await assert.rejects(onFunction({ next: fail(action) }), action);
  for (const expected of [new Response(null), { isNotFound: true }]) {
    await assert.rejects(onRequest({ request, next: fail(expected) }));
    await assert.rejects(onFunction({ next: fail(expected) }));
  }

  const render = captureLoaderErrors(tracker, () => "page");
  const matches = [{}, { error: loader }, { error: { isNotFound: true } }];
  assert.equal(render({ request, router: { state: { matches } } }), "page");
  assert.deepEqual(captured, [
    [route, "/cart"],
    [action, undefined],
    [loader, "/cart"],
  ]);

  assert.equal(await onRequest({ request, next: () => "next" }), "next");
  const report = new Request("https://shop.example/__errors", {
    method: "POST",
  });
  await onRequest({ request: report, next: () => "next" });
  assert.equal(received.length, 1);
});

test("the browser leaves errors from the server to the server", async () => {
  const { createReporter } = await import("../src/browser.ts");
  const sent: Array<string> = [];
  const { capture, flush } = createReporter({
    app: "shop",
    version: "1",
    platform: "browser",
    send: async ({ message }) => void sent.push(message),
  });
  const error = new TypeError("from the server");
  assert.equal(serverErrors.test(error), true);
  const copy = serverErrors.fromSerializable(
    serverErrors.toSerializable(error),
  );
  assert.equal(copy.message, "from the server");
  capture(copy);
  capture(new Error("from the browser"));
  await flush();
  assert.deepEqual(sent, ["from the browser"]);
});
