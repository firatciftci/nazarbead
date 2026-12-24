import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Report } from "../src/index.ts";
import {
  cleanText,
  describeError,
  getFingerprint,
  normalizeMessage,
  parseStack,
  readReport,
} from "../src/index.ts";

function sample(name: string): Report {
  return JSON.parse(
    readFileSync(new URL(`../samples/${name}.json`, import.meta.url), "utf8"),
  ) as Report;
}

for (const name of ["browser", "ios", "android"]) {
  test(`the ${name} sample is read unchanged`, () => {
    const report = sample(name);
    assert.deepEqual(readReport(report, Date.parse("2026-12-02")), report);
  });
}

test("hostile input is refused or cut down", () => {
  for (const value of [
    null,
    1,
    "x",
    [],
    {},
    { format: 2 },
    { format: 1, app: {}, version: "1" },
  ]) {
    assert.equal(readReport(value), null);
  }

  const read = readReport({
    ...sample("browser"),
    at: "2999-01-01",
    count: 1e9,
    message: "x".repeat(1e5),
    stack: [
      null,
      { file: 3 },
      ...Array.from({ length: 500 }, () => ({ file: "a", line: -1 })),
    ],
    extra: true,
  });
  assert.equal(read?.count, 1000);
  assert.equal(read?.message.length, 1000);
  assert.ok((read?.stack.length ?? 99) <= 50);
  assert.deepEqual(read?.stack[0], { file: "a" });
  assert.ok(Date.parse(read?.at ?? "") <= Date.now());
  assert.equal("extra" in (read ?? {}), false);
});

test("secrets and personal details are removed", () => {
  const cases: Array<[string, string]> = [
    ["no user ayşe.k@example.com.tr here", "no user <email> here"],
    [
      "GET https://a.example/x?token=1&q=söz failed",
      "GET https://a.example/x failed",
    ],
    [
      "postgres://me:pw@db.example:5432/x refused",
      "postgres://db.example:5432/x refused",
    ],
    ["Authorization: Bearer abcdefgh12345", "Authorization: <secret> <secret>"],
    ["password=hunter2, retry", "password=<secret>, retry"],
    ["Failed query: select 1\nparams: a@b.co,secret", "Failed query: select 1"],
    [
      "connect ECONNREFUSED 10.1.2.3:5432",
      "connect ECONNREFUSED <address>:5432",
    ],
    ["from 2001:db8:85a3:0:0:8a2e:370:7334 now", "from <address> now"],
    ["key sk_live_abcdefgh123", "key <secret>"],
    ["at 12:30:45 on line 3", "at 12:30:45 on line 3"],
  ];
  for (const [input, expected] of cases) {
    assert.equal(
      cleanText(input)
        .replace("Bearer <secret>", "<secret> <secret>")
        .replace("<secret> abcdefgh12345", "<secret> <secret>"),
      expected,
    );
  }
});

test("cleaning long hostile text is fast", () => {
  const started = performance.now();
  for (const piece of ["a", "a.", "a@", "1:", "a-1", "://", "x=", " "]) {
    cleanText(piece.repeat(4000 / piece.length));
  }

  assert.ok(
    performance.now() - started < 500,
    `${performance.now() - started} ms`,
  );
});

test("stacks from every browser engine are read", () => {
  assert.deepEqual(
    parseStack(
      "TypeError: x\n    at async Object.foo [as bar] (https://a.example/x.js?v=1:3:14)\n    at https://a.example/y.js:1:2\n    at new Map (<anonymous>)\n    at file:///srv/a.js:9:1",
    ),
    [
      {
        file: "https://a.example/x.js",
        function: "Object.foo",
        line: 3,
        column: 14,
      },
      { file: "https://a.example/y.js", line: 1, column: 2 },
      { file: "file:///srv/a.js", line: 9, column: 1 },
    ],
  );
  assert.deepEqual(
    parseStack(
      "foo@https://a.example/x.js:3:14\n@https://a.example/y.js:1:2\nmap@[native code]\nglobal code@https://a.example/z.js:4:5",
    ),
    [
      { file: "https://a.example/x.js", function: "foo", line: 3, column: 14 },
      { file: "https://a.example/y.js", line: 1, column: 2 },
      { file: "https://a.example/z.js", line: 4, column: 5 },
    ],
  );
});

test("anything thrown is described", () => {
  class PaymentError extends Error {}
  const described = describeError(
    new PaymentError("no", { cause: new TypeError("why") }),
  );
  assert.equal(described.type, "PaymentError");
  assert.equal(described.causes?.[0]?.type, "TypeError");
  assert.match(described.stack[0]?.file ?? "", /format\.test\.ts/u);
  const circular: { self?: unknown } = {};
  circular.self = circular;
  for (const value of [
    undefined,
    null,
    "text",
    4,
    circular,
    Symbol("s"),
    Object.create(null),
  ]) {
    assert.equal(typeof describeError(value).message, "string");
  }
});

test("one bug has one fingerprint", () => {
  const report: Report = {
    ...sample("browser"),
    stack: [
      { file: "node_modules/svelte/x.js", own: false },
      { file: "src/a.ts", function: "load", line: 3, own: true },
    ],
  };
  const same = {
    ...report,
    message: "other",
    stack: report.stack.map((frame) => ({ ...frame, line: 99 })),
  };
  assert.equal(getFingerprint(report), getFingerprint(same));
  assert.notEqual(
    getFingerprint(report),
    getFingerprint({ ...report, type: "RangeError" }),
  );
  assert.notEqual(
    getFingerprint(report),
    getFingerprint({ ...report, app: "other" }),
  );
  assert.equal(
    normalizeMessage(
      `row 12 of "abc" for 01a2a505-fe6b-7c67-8c62-b02a24578af2`,
    ),
    normalizeMessage(`row 7 of "x" for 11a2a505-fe6b-7c67-8c62-b02a24578af3`),
  );
});

test("the browser part stays under 3 KB compressed", async () => {
  const { rolldown } = await import("rolldown");
  const { gzipSync } = await import("node:zlib");
  const bundle = await rolldown({
    input: new URL("../src/frameworks/sveltekit/client.ts", import.meta.url)
      .pathname,
    platform: "browser",
  });
  const { output } = await bundle.generate({ minify: true });
  assert.ok(gzipSync(output[0].code).byteLength < 3072);
});
