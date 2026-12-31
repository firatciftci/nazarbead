import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { rolldown } from "rolldown";
import type { TrackerOptions } from "../src/node.ts";
import type { Batch, SavedIssue, Storage } from "../src/storage.ts";
import { createTracker } from "../src/node.ts";
import { openTestDatabase } from "./database.ts";

const base = { app: "shop", secret: "s" };

function post(report: object, headers: Record<string, string> = {}) {
  return new Request("https://shop.example/__errors", {
    method: "POST",
    body: JSON.stringify(report),
    headers: { "user-agent": "Test/1", ...headers },
  });
}

function browserReport(fields: object = {}) {
  return {
    format: 1,
    app: "shop",
    platform: "browser",
    version: "v1",
    type: "TypeError",
    message: "x is undefined",
    stack: [],
    at: new Date().toISOString(),
    count: 1,
    path: "/cart?secret=1",
    ...fields,
  };
}

test("a report travels from the browser to an issue", async () => {
  await using database = await openTestDatabase();
  const saved: Array<SavedIssue> = [];
  const options: TrackerOptions = {
    ...base,
    version: "v1",
    storage: database.storage,
    onSaved: (issues) => void saved.push(...issues),
  };
  const tracker = createTracker(options);
  for (const [address, user] of [
    ["1.1.1.1", "u1"],
    ["1.1.1.1", null],
    ["2.2.2.2", null],
  ] as const) {
    const response = await tracker.receive(post(browserReport({ count: 2 })), {
      address,
      getUser: async () => user,
    });
    assert.equal(response.status, 204);
  }

  await tracker.flush();
  const [issue] = await database.storage.list();
  assert.equal(issue?.count, 6);
  assert.equal(issue?.people, 2);
  assert.equal(issue?.days.length, 14);
  assert.equal(issue?.days[13], 6);
  assert.deepEqual(
    saved.map(({ change }) => change),
    ["new"],
  );
  const details = await database.storage.get(issue?.id ?? "");
  assert.deepEqual(details?.paths, [{ name: "/cart", count: 3 }]);
  assert.deepEqual(details?.systems, [{ name: "Test/1", count: 3 }]);
  assert.equal(details?.examples[2]?.user, "u1");
  assert.equal(JSON.stringify(details).includes("1.1.1.1"), false);

  await database.storage.forgetUser("u1");
  assert.equal(
    JSON.stringify(await database.storage.get(issue?.id ?? "")).includes("u1"),
    false,
  );

  await tracker.receive(post(browserReport()));
  await tracker.flush();
  assert.equal(saved.at(-1)?.change, null);
  await tracker.close();
});

test("a resolved issue returns only from a newer version", async () => {
  await using database = await openTestDatabase();
  const saved: Array<SavedIssue> = [];
  const options = {
    ...base,
    storage: database.storage,
    onSaved: (issues: Array<SavedIssue>) => void saved.push(...issues),
  };
  const error = () => browserReport({ message: "row 5 missing" });
  const first = createTracker({ ...options, version: "v1" });
  await first.receive(post(error()));
  await first.flush();
  const id = saved[0]?.id ?? "";
  await database.storage.setState([id], "resolved", "admin");
  await first.receive(post(error()));
  await first.flush();
  assert.equal((await database.storage.get(id))?.state, "resolved");

  const second = createTracker({ ...options, version: "v2" });
  await second.receive(post(error()));
  await second.flush();
  assert.equal(saved.at(-1)?.change, null, "an old tab must not reopen it");
  await second.receive(
    post(browserReport({ version: "v2", message: "row 9 missing" })),
  );
  await second.flush();
  assert.equal(saved.at(-1)?.change, "returned");
  assert.equal((await database.storage.get(id))?.state, "open");

  await database.storage.setState([id], "ignored", "admin");
  const third = createTracker({ ...options, version: "v3" });
  await third.receive(
    post(browserReport({ version: "v3", message: "row 9 missing" })),
  );
  await third.receive(
    post(browserReport({ version: "v1", type: "Unknown", message: "old" })),
  );
  await third.flush();
  assert.equal((await database.storage.get(id))?.state, "ignored");
  assert.deepEqual(
    (await database.storage.list()).map(({ type }) => type).toSorted(),
    ["OldVersion", "TypeError"],
  );
  await Promise.all([first.close(), second.close(), third.close()]);
});

test("bad, large, and repeated requests are refused and counted", async () => {
  await using database = await openTestDatabase();
  const tracker = createTracker({
    ...base,
    version: "v1",
    storage: database.storage,
  });
  assert.equal(
    (await tracker.receive(new Request("https://x.example/__errors"))).status,
    405,
  );
  assert.equal((await tracker.receive(post({ nope: 1 }))).status, 400);
  assert.equal(
    (await tracker.receive(post(browserReport({ app: "other" })))).status,
    400,
  );
  assert.equal(
    (await tracker.receive(post(browserReport({ platform: "node" })))).status,
    400,
  );
  assert.equal(
    (
      await tracker.receive(
        post(browserReport({ message: "x".repeat(40_000) })),
      )
    ).status,
    400,
  );
  const statuses = new Set<number>();
  for (let index = 0; index < 100; index++) {
    statuses.add(
      (await tracker.receive(post(browserReport()), { address: "9.9.9.9" }))
        .status,
    );
  }

  assert.deepEqual(statuses, new Set([204, 429]));
  await tracker.flush();
  const { dropped } = await database.storage.getHealth();
  assert.deepEqual(
    dropped.map(({ reason, count }) => [reason, count]).toSorted(),
    [
      ["not a valid report", 4],
      ["too many from one address", 40],
    ],
  );
  await tracker.close();
});

test("a storm of 10,000 errors stays small", async () => {
  await using database = await openTestDatabase();
  const tracker = createTracker({
    ...base,
    version: "v1",
    storage: database.storage,
  });
  const started = performance.now();
  for (let index = 0; index < 10_000; index++) {
    tracker.capture(new Error(`storm ${index}`));
  }

  assert.ok(
    performance.now() - started < 2000,
    `${performance.now() - started} ms`,
  );
  await tracker.flush();
  await tracker.flush();
  const issues = await database.storage.list();
  const { dropped } = await database.storage.getHealth();
  assert.equal(issues.length, 1);
  assert.equal(issues[0]?.count, 1000);
  assert.equal(dropped[0]?.count, 9000);
  assert.equal(
    (await database.storage.findSpikes()).length,
    0,
    "a new issue is not also a spike",
  );
  await tracker.close();
});

function breakable(storage: Storage) {
  const state = { isDown: true };
  return {
    state,
    storage: {
      ...storage,
      save: async (batch: Batch) => {
        if (state.isDown) {
          throw new Error("connect postgres://me:pw@db.example failed");
        }

        return storage.save(batch);
      },
    },
  };
}

test("reports wait for a failing database, and are saved once it is back", async (context) => {
  await using database = await openTestDatabase();
  const { state, storage } = breakable(database.storage);
  const log = context.mock.method(console, "error", () => {});
  const tracker = createTracker({ ...base, version: "v1", storage });
  tracker.capture(new Error("first"));
  await tracker.flush();
  tracker.capture(new TypeError("second"));
  await tracker.flush();
  const line = String(log.mock.calls[1]?.arguments[0]);
  assert.match(line, /"waiting":2/u);
  assert.equal(line.includes("pw@"), false);

  state.isDown = false;
  await tracker.flush();
  await tracker.flush();
  const issues = await database.storage.list();
  assert.deepEqual(
    issues.map(({ message, count }) => [message, count]).toSorted(),
    [
      ["first", 1],
      ["second", 1],
    ],
  );
  assert.deepEqual((await database.storage.getHealth()).dropped, []);
  await tracker.close();
});

test("reports that fail for half an hour are logged and counted, and newer ones are kept", async (context) => {
  await using database = await openTestDatabase();
  const { state, storage } = breakable(database.storage);
  const log = context.mock.method(console, "error", () => {});
  const now = Date.now();
  context.mock.timers.enable({ apis: ["Date"], now });
  const tracker = createTracker({ ...base, version: "v1", storage });
  tracker.capture(new Error("old"));
  await tracker.flush();
  context.mock.timers.setTime(now + 1_800_000);
  tracker.capture(new Error("new"));
  await tracker.flush();
  const line = String(log.mock.calls[1]?.arguments[0]);
  assert.match(line, /"lost":1/u);
  assert.equal(line.includes("pw@"), false);

  state.isDown = false;
  await tracker.flush();
  const issues = await database.storage.list();
  assert.deepEqual(
    issues.map(({ message }) => message),
    ["new"],
  );
  assert.deepEqual((await database.storage.getHealth()).dropped, [
    { app: "shop", reason: "not saved", count: 1 },
  ]);
  await tracker.close();
});

test("at most 1,000 reports wait for a failing database", async (context) => {
  await using database = await openTestDatabase();
  const { state, storage } = breakable(database.storage);
  context.mock.method(console, "error", () => {});
  const tracker = createTracker({ ...base, version: "v1", storage });
  for (let index = 0; index < 600; index++) {
    tracker.capture(new Error("repeated"));
  }

  const flushed = tracker.flush();
  for (let index = 0; index < 600; index++) {
    tracker.capture(new Error("repeated"));
  }

  await flushed;
  state.isDown = false;
  await tracker.flush();
  const issues = await database.storage.list();
  let total = 0;
  for (const { count } of issues) {
    total += count;
  }

  assert.equal(total, 1000);
  assert.deepEqual((await database.storage.getHealth()).dropped, [
    { app: "shop", reason: "queue full", count: 200 },
  ]);
  await tracker.close();
});

test("closing while the database is down logs what is lost", async (context) => {
  await using database = await openTestDatabase();
  const { storage } = breakable(database.storage);
  const log = context.mock.method(console, "error", () => {});
  const tracker = createTracker({ ...base, version: "v1", storage });
  tracker.capture(new Error("lost"));
  await tracker.close();
  assert.match(String(log.mock.calls[0]?.arguments[0]), /"lost":1/u);
});

test("a failing onSaved does not save reports twice", async (context) => {
  await using database = await openTestDatabase();
  context.mock.method(console, "error", () => {});
  const tracker = createTracker({
    ...base,
    version: "v1",
    storage: database.storage,
    onSaved: () => {
      throw new Error("mail server is down");
    },
  });
  tracker.capture(new Error("once"));
  await tracker.flush();
  await tracker.flush();
  const issues = await database.storage.list();
  assert.deepEqual(
    issues.map(({ count }) => count),
    [1],
  );
  assert.deepEqual((await database.storage.getHealth()).dropped, []);
  await tracker.close();
});

test("a minified browser stack is translated to our own code", async () => {
  await using database = await openTestDatabase();
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "nazarbead-")));
  mkdirSync(join(directory, "src"));
  writeFileSync(
    join(directory, "src/cart.ts"),
    "export function readTotal(cart) {\n  return cart.total.amount;\n}\n",
  );
  writeFileSync(
    join(directory, "src/main.ts"),
    'import { readTotal } from "./cart.ts";\nexport function openCart() {\n  return readTotal({});\n}\nglobalThis.openCart = openCart;\n',
  );
  const bundle = await rolldown({
    input: join(directory, "src/main.ts"),
    cwd: directory,
  });
  await bundle.write({
    dir: join(directory, "_app"),
    entryFileNames: "x.js",
    minify: { compress: { target: "esnext" }, mangle: true, codegen: true },
    sourcemap: "hidden",
    keepNames: false,
  });
  const { openCart } = (await import(join(directory, "_app/x.js"))) as {
    openCart: () => void;
  };
  let stack = "";
  try {
    openCart();
  } catch (error) {
    stack = (error as Error).stack ?? "";
  }

  const { parseStack } = await import("../src/stack.ts");
  const frames = parseStack(
    stack
      .replaceAll(`file://${directory}`, "https://shop.example")
      .replaceAll(directory, "https://shop.example"),
  );
  const tracker = createTracker({
    ...base,
    version: "v1",
    storage: database.storage,
    mapsDirectory: directory,
  });
  await tracker.receive(
    post(
      browserReport({
        stack: [
          ...frames,
          {
            file: "https://shop.example/%2e%2e/%2e%2e/etc/passwd",
            line: 1,
            column: 1,
          },
        ],
      }),
    ),
  );
  await tracker.flush();
  const [issue] = await database.storage.list();
  assert.match(issue?.culprit ?? "", /^src\/(?:cart|main)\.ts/u);
  const details = await database.storage.get(issue?.id ?? "");
  assert.equal(details?.examples[0]?.report.stack[0]?.own, true);
  assert.equal(details?.examples[0]?.report.stack[0]?.line, 2);
  await tracker.close();
});

test("a crash is saved before the process exits as failed", async () => {
  await using database = await openTestDatabase();
  const { connectionString } = database.pool.options;
  const script = `
    import pg from "pg";
    import { createTracker } from ${JSON.stringify(new URL("../src/node.ts", import.meta.url).href)};
    import { createPostgresStorage } from ${JSON.stringify(new URL("../src/postgres.ts", import.meta.url).href)};
    const storage = createPostgresStorage(new pg.Pool({ connectionString: ${JSON.stringify(connectionString)} }));
    createTracker({ app: "shop", version: "v1", secret: "s", storage }).exitOnCrash();
    Promise.reject(new RangeError("fatal"));
    setInterval(() => {}, 1000);`;
  const result = spawnSync(
    process.execPath,
    ["--input-type=module-typescript", "-e", script],
    {
      encoding: "utf8",
      timeout: 20_000,
      cwd: new URL("..", import.meta.url).pathname,
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /RangeError: fatal/u);
  assert.equal((await database.storage.list())[0]?.type, "RangeError");
});

test("a sudden rise is reported once", async () => {
  await using database = await openTestDatabase();
  const tracker = createTracker({
    ...base,
    version: "v1",
    storage: database.storage,
  });
  tracker.capture(new Error("steady"));
  await tracker.flush();
  await database.pool.query(
    "update nazarbead.issues set first_at = now() - interval '3 days'",
  );
  assert.equal((await database.storage.findSpikes()).length, 0);
  for (let index = 0; index < 30; index++) {
    tracker.capture(new Error("steady"));
  }

  await tracker.flush();
  assert.deepEqual(
    (await database.storage.findSpikes()).map(({ count }) => count),
    [31],
  );
  assert.equal((await database.storage.findSpikes()).length, 0);
  await database.storage.maintain();
  await tracker.close();
});
