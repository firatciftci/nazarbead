import type { AddressInfo } from "node:net";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { test } from "node:test";
import type { Report } from "../src/index.ts";
import { createTracker } from "../src/node.ts";
import { createSentryMiddleware } from "../src/sentry.ts";
import { withErrors } from "../src/workers.ts";
import { openTestDatabase } from "./database.ts";

test("Sentry's own library can report here", async () => {
  await using database = await openTestDatabase();
  const tracker = createTracker({
    app: "shop",
    version: "1",
    secret: "s",
    storage: database.storage,
    acceptedApps: ["shop-worker"],
  });
  const middleware = createSentryMiddleware(tracker, {
    projects: { "7": "shop-worker" },
  });
  const server = createServer((incoming, outgoing) => {
    const request = new Request(
      new URL(incoming.url ?? "/", "http://localhost"),
      {
        method: "POST",
        headers: incoming.headers as Record<string, string>,
        body: Readable.toWeb(incoming) as ReadableStream<Uint8Array>,
        duplex: "half",
      } as RequestInit,
    );
    void middleware(request, () => new Response(null, { status: 404 })).then(
      async (response) => {
        outgoing.writeHead(response.status).end(await response.text());
      },
    );
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const Sentry = await import("@sentry/node");
  Sentry.init({
    dsn: `http://key@localhost:${(server.address() as AddressInfo).port}/7`,
    release: "v9",
    tracesSampleRate: 1,
  });
  Sentry.setUser({ id: "u7", email: "ada@example.com", ip_address: "1.2.3.4" });
  Sentry.captureException(
    new RangeError("too far for ada@example.com", {
      cause: new Error("inner"),
    }),
  );
  await Sentry.close(5000);
  await tracker.flush();
  const [issue] = await database.storage.list();
  assert.equal(issue?.app, "shop-worker");
  assert.equal(issue?.type, "RangeError");
  assert.equal(issue?.message, "too far for <email>");
  const details = await database.storage.get(issue?.id ?? "");
  const example = details?.examples[0];
  assert.equal(example?.user, "u7");
  assert.equal(example?.report.version, "v9");
  assert.equal(example?.report.causes?.[0]?.message, "inner");
  assert.match(example?.report.stack[0]?.file ?? "", /translators\.test/u);
  assert.equal(/ada@|1\.2\.3\.4/u.test(JSON.stringify(details)), false);
  await tracker.close();
  server.close();
  server.closeAllConnections();
});

test("a Worker reports its error and still fails", async (context) => {
  const sent: Array<Report> = [];
  context.mock.method(
    globalThis,
    "fetch",
    async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)) as Report);
      return new Response(null, { status: 204 });
    },
  );
  const waiting: Array<Promise<unknown>> = [];
  const worker = withErrors(
    {
      async fetch(request: Request): Promise<Response> {
        if (request.url.endsWith("/ok")) {
          return new Response("ok");
        }

        throw new TypeError("no key");
      },
    },
    {
      app: "shop-worker",
      endpoint: "https://shop.example/__errors",
      getVersion: (env: { version: string }) => env.version,
    },
  );
  const call = worker.fetch.bind(worker) as (
    request: Request,
    env: object,
    context: object,
  ) => Promise<Response>;
  const worldwide = {
    waitUntil: (promise: Promise<unknown>) => void waiting.push(promise),
  };
  assert.equal(
    await (
      await call(
        new Request("https://w.example/ok"),
        { version: "5" },
        worldwide,
      )
    ).text(),
    "ok",
  );
  await assert.rejects(
    call(new Request("https://w.example/a?key=1"), { version: "5" }, worldwide),
    /no key/u,
  );
  await Promise.all(waiting);
  assert.equal(sent.length, 1);
  assert.deepEqual(
    [sent[0]?.type, sent[0]?.version, sent[0]?.path, sent[0]?.platform],
    ["TypeError", "5", "/a", "worker"],
  );
});
