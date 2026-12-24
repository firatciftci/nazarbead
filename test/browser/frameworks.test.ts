import { JSDOM } from "jsdom";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { before, test } from "node:test";
import type { CaptureTarget } from "../../src/browser.ts";

const { window } = new JSDOM("<!doctype html><body></body>", {
  pretendToBeVisual: true,
  url: "https://shop.example/cart?x=1",
});
for (const name of Object.getOwnPropertyNames(window)) {
  if (!Object.hasOwn(globalThis, name)) {
    Object.defineProperty(globalThis, name, {
      value: window[name as never],
      configurable: true,
      writable: true,
    });
  }
}

Object.assign(globalThis, {
  window,
  document: window.document,
  addEventListener: window.addEventListener.bind(window),
  AbortController: window.AbortController,
});
before(() => {
  console.error = () => {};
});

function createTarget() {
  const captured: Array<unknown> = [];
  return {
    captured,
    capture: (error: unknown) => void captured.push(error),
  } satisfies CaptureTarget & { captured: Array<unknown> };
}

function createRoot() {
  const root = document.createElement("div");
  document.body.append(root);
  return root;
}

const wait = async (ms = 20) =>
  new Promise((resolve) => setTimeout(resolve, ms));

test("React: root options and the boundary", async () => {
  const { createElement } = await import("react");
  const client = await import("react-dom/client");
  const { createRootOptions, ErrorBoundary } =
    await import("../../src/frameworks/react.ts");
  const target = createTarget();
  const Broken = () => {
    throw new Error("react");
  };
  const element = createRoot();
  client
    .createRoot(element, createRootOptions(target))
    .render(
      createElement(
        ErrorBoundary,
        {
          tracker: target,
          fallback: (error) => `failed: ${(error as Error).message}`,
        },
        createElement(Broken),
      ),
    );
  await wait();
  assert.equal(element.textContent, "failed: react");
  assert.equal(new Set(target.captured).size, 1);
  client
    .createRoot(createRoot(), createRootOptions(target))
    .render(createElement(Broken));
  await wait();
  assert.equal(new Set(target.captured).size, 2);
});

test("Vue: the plugin keeps an existing handler", async () => {
  const { createApp } = await import("vue");
  const { createErrorsPlugin } = await import("../../src/frameworks/vue.ts");
  const target = createTarget();
  const app = createApp({
    setup() {
      throw new Error("vue");
    },
  });
  let previous = 0;
  app.config.errorHandler = () => void previous++;
  app.config.warnHandler = () => {};
  app.use(createErrorsPlugin(target)).mount(createRoot());
  assert.equal((target.captured[0] as Error).message, "vue");
  assert.equal(previous, 1);
});

test("Svelte 5: a boundary", async () => {
  const { compile } = await import("svelte/compiler");
  const { mount } = await import("svelte");
  const { createBoundaryHandler } =
    await import("../../src/frameworks/svelte.ts");
  const directory = mkdtempSync(join(import.meta.dirname, "tmp-"));
  const { js } = compile(
    `<script>let { onerror } = $props(); function fail() { throw new Error("svelte"); }</script>
     <svelte:boundary {onerror}>{fail()}{#snippet failed()}failed{/snippet}</svelte:boundary>`,
    { generate: "client", filename: "Test.svelte" },
  );
  writeFileSync(join(directory, "test.js"), js.code);
  try {
    const { default: Component } = (await import(
      join(directory, "test.js")
    )) as { default: Parameters<typeof mount>[0] };
    const target = createTarget();
    const element = createRoot();
    mount(Component, {
      target: element,
      props: { onerror: createBoundaryHandler(target) },
    });
    await wait();
    assert.match(element.textContent ?? "", /failed/u);
    assert.equal((target.captured[0] as Error).message, "svelte");
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test("Solid 2: errors that a boundary catches", async () => {
  const { createComponent, Errored } = await import("solid-js");
  const { render } = await import("@solidjs/web");
  const { createErrorHook } = await import("../../src/frameworks/solid.ts");
  const target = createTarget();
  const element = createRoot();
  render(
    () =>
      createComponent(Errored, {
        fallback: "failed",
        get children(): never {
          throw new Error("solid");
        },
      }),
    element,
    undefined,
    { onError: createErrorHook(target) },
  );
  await wait();
  assert.equal(element.textContent, "failed");
  assert.equal((target.captured[0] as Error).message, "solid");
});

test("React Native: fatal errors are sent before the app closes, and kept when offline", async () => {
  const { startReactNativeTracker } =
    await import("../../src/frameworks/react-native.ts");
  const items = new Map<string, string>();
  const storage = {
    getItem: async (key: string) => items.get(key) ?? null,
    setItem: async (key: string, value: string) => items.set(key, value),
  };
  const order: Array<string> = [];
  let handler = (_error: unknown, _isFatal?: boolean) =>
    void order.push("closed");
  let reject = (_id: number, _error: unknown) => {};
  let isOnline = true;
  Object.assign(globalThis, {
    ErrorUtils: {
      getGlobalHandler: () => handler,
      setGlobalHandler: (next: typeof handler) => void (handler = next),
    },
    HermesInternal: {
      enablePromiseRejectionTracker: (options: {
        onUnhandled: typeof reject;
      }) => void (reject = options.onUnhandled),
    },
    fetch: async (_url: string, { body }: { body: string }) => {
      if (!isOnline) {
        throw new Error("offline");
      }

      order.push((JSON.parse(body) as { message: string }).message);
      return new Response(null, { status: 204 });
    },
  });
  console.warn = () => {};
  const options = {
    app: "shop-app",
    version: "1",
    endpoint: "https://shop.example/__errors",
    storage,
  };
  startReactNativeTracker(options);
  await wait();
  handler(new Error("fatal"), true);
  await wait(50);
  assert.deepEqual(order, ["fatal", "closed"]);
  isOnline = false;
  handler(new Error("offline one"), true);
  await wait(50);
  assert.match(items.get("nazarbead") ?? "", /offline one/u);
  isOnline = true;
  startReactNativeTracker(options);
  await wait(50);
  assert.ok(order.includes("offline one"));
  assert.equal(items.get("nazarbead"), "[]");
  reject(1, new Error("promise"));
  await wait(1100);
  assert.ok(order.includes("promise"));
});

test("the browser tracker sends once per error and gives up after ten", async () => {
  const { startBrowserTracker } = await import("../../src/browser.ts");
  const bodies: Array<{ count: number; path: string; message: string }> = [];
  Object.assign(globalThis, {
    fetch: async (_url: string, { body }: { body: string }) => {
      bodies.push(JSON.parse(body) as (typeof bodies)[number]);
      return new Response();
    },
  });
  const tracker = startBrowserTracker({ app: "shop", version: "1" });
  const error = new Error("same");
  tracker.capture(error);
  tracker.capture(error);
  for (let index = 0; index < 5; index++) {
    tracker.capture(new Error("loop"));
  }

  tracker.capture(new Error("Script error."));
  tracker.capture(
    new Error("Skipping view transition because viewport size changed."),
  );
  tracker.capture(new ReferenceError("Can't find variable: __gCrWeb"));
  tracker.capture(
    new TypeError(
      "undefined is not an object (evaluating 'window.__firefox__.reader')",
    ),
  );
  tracker.capture(new TypeError("Failed to fetch"));
  for (let index = 0; index < 30; index++) {
    tracker.capture(new Error(`different ${index}`));
  }

  tracker.stop();
  await wait();
  assert.equal(bodies.length, 10);
  assert.deepEqual(
    bodies
      .slice(0, 2)
      .map(({ message, count, path }) => [message, count, path]),
    [
      ["same", 1, "/cart"],
      ["loop", 5, "/cart"],
    ],
  );
});
