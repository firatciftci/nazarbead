import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync, spawnSync } from "node:child_process";
import {
  createReadStream,
  mkdtempSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { rolldown } from "rolldown";
import type { Cause, Frame, Report } from "../src/report.ts";
import { readAppleSymbols } from "../src/apple.ts";
import { getFingerprint } from "../src/group.ts";
import { createTracker } from "../src/node.ts";
import { openR8Mapping, translateR8, translateR8Error } from "../src/r8.ts";
import { openTestDatabase } from "./database.ts";

type Database = Awaited<ReturnType<typeof openTestDatabase>>;

const UUID = "4F70D497-5C18-331A-917E-2AA36B7BA5D5";
const version = "3.2 (41)";
const cli = new URL("../src/cli.ts", import.meta.url).pathname;

function fixture(path: string): string {
  return new URL(`fixtures/${path}`, import.meta.url).pathname;
}

function runCli(database: Database, cwd: string, ...options: Array<string>) {
  return spawnSync(process.execPath, [cli, "symbols", ...options], {
    encoding: "utf8",
    cwd,
    env: {
      ...process.env,
      DATABASE_URL: database.pool.options.connectionString,
    },
  });
}

async function receive(
  database: Database,
  report: Partial<Report> & {
    app: string;
    platform: Report["platform"];
    stack: Array<Frame>;
  },
) {
  const tracker = createTracker({
    app: "shop",
    version: "server",
    secret: "s",
    storage: database.storage,
    acceptedApps: ["shop-ios", "shop-android", "shop-app"],
  });
  const response = await tracker.receive(
    new Request("https://shop.example/__errors", {
      method: "POST",
      body: JSON.stringify({
        format: 1,
        version,
        type: "Error",
        message: "x",
        at: new Date().toISOString(),
        count: 1,
        ...report,
      }),
    }),
  );
  assert.equal(response.status, 204);
  await tracker.close();
  const [issue] = await database.storage.list({ app: report.app });
  const details = await database.storage.get(issue?.id ?? "");
  return {
    issue,
    count: details?.examples.length,
    report: details?.examples[0]?.report,
  };
}

const crash: Array<Frame> = [
  { file: "Shop", function: `${UUID}+2052`, own: true },
  { file: "Shop", function: `${UUID}+2292`, own: true },
  { file: "Shop", function: `${UUID}+2188`, own: true },
  {
    file: "dyld",
    function: "A78F36BC-F394-3F6A-B97E-83107986D2AC+204688",
    own: false,
  },
];

const translatedCrash: Array<Frame> = [
  {
    file: "Shop",
    function: "Swift runtime failure: Index out of range",
    own: false,
  },
  { file: "Cart.swift", function: "Cart.readPrice(_:)", line: 15, own: true },
  { file: "Cart.swift", function: "Cart.readTotal(_:)", line: 8, own: true },
  {
    file: "Cart.swift",
    function: "static Shop.pay(_:_:)",
    line: 23,
    own: true,
  },
  { file: "Cart.swift", function: "static Shop.main()", line: 27, own: true },
];

test("an iOS crash is translated with a dSYM's functions, lines, and inlined calls", async () => {
  await using database = await openTestDatabase();
  const lines = createInterface({
    input: createReadStream(fixture("apple/symbols.txt")),
  });
  const tables = await readAppleSymbols(lines, "/work");
  assert.deepEqual(
    tables.map(({ uuid }) => uuid),
    [UUID],
  );
  await database.storage.saveSymbols({
    app: "shop-ios",
    version,
    build: UUID,
    format: "apple",
    data: gzipSync(JSON.stringify(tables[0])),
  });
  const { issue, report } = await receive(database, {
    app: "shop-ios",
    platform: "ios",
    type: "EXC_BREAKPOINT",
    message: "SIGTRAP",
    stack: crash,
  });
  assert.deepEqual(report?.stack.slice(0, 5), translatedCrash);
  assert.deepEqual(report?.stack.at(-1), crash.at(-1));
  assert.equal(issue?.culprit, "Cart.swift · Cart.readPrice(_:)");
});

test(
  "the command reads a real dSYM",
  { skip: process.platform !== "darwin" },
  async () => {
    await using database = await openTestDatabase();
    const result = runCli(
      database,
      "/",
      "--app",
      "shop-ios",
      "--version",
      version,
      fixture("apple/Shop.dSYM"),
    );
    assert.equal(result.status, 0, result.stderr);
    const { report } = await receive(database, {
      app: "shop-ios",
      platform: "ios",
      stack: crash,
    });
    assert.deepEqual(
      report?.stack.slice(0, 5),
      translatedCrash.map((frame) =>
        frame.line === undefined
          ? frame
          : { ...frame, file: `work/${frame.file}` },
      ),
    );
  },
);

test("an Android crash and its cause are translated with an R8 mapping", async () => {
  await using database = await openTestDatabase();
  const result = runCli(
    database,
    "/",
    "--app",
    "shop-android",
    "--version",
    version,
    fixture("r8/mapping.txt"),
  );
  assert.equal(result.status, 0, result.stderr);
  const causes: Array<Cause> = [
    {
      type: "java.lang.IndexOutOfBoundsException",
      message: "Index: 2 Size: 2",
      stack: [
        {
          file: "Unknown Source",
          function: "java.util.ImmutableCollections$List12.get",
          own: false,
        },
        {
          file: "SourceFile",
          function: "com.example.shop.Shop.main",
          line: 3,
          own: true,
        },
      ],
    },
  ];
  const { issue, report } = await receive(database, {
    app: "shop-android",
    platform: "android",
    type: "com.example.shop.a",
    message: "No item 3",
    stack: [
      {
        file: "SourceFile",
        function: "com.example.shop.Shop.main",
        line: 6,
        own: true,
      },
    ],
    causes,
  });
  assert.equal(issue?.type, "com.example.shop.Shop$CartException");
  assert.deepEqual(report?.stack, [
    {
      file: "Shop.java",
      function: "com.example.shop.Shop$Checkout.pay",
      line: 43,
      own: true,
    },
    {
      file: "Shop.java",
      function: "com.example.shop.Shop.main",
      line: 51,
      own: true,
    },
  ]);
  assert.deepEqual(report?.causes?.[0]?.stack, [
    causes[0]?.stack[0],
    {
      file: "Shop.java",
      function: "com.example.shop.Shop$Cart.readPrice",
      line: 20,
      own: true,
    },
    {
      file: "Shop.java",
      function: "com.example.shop.Shop$Cart.readTotal",
      line: 26,
      own: true,
    },
    {
      file: "Shop.java",
      function: "com.example.shop.Shop$Checkout.pay",
      line: 41,
      own: true,
    },
    {
      file: "Shop.java",
      function: "com.example.shop.Shop.main",
      line: 51,
      own: true,
    },
  ]);
});

test("R8 outlines, renamed methods, and frames without lines are translated", () => {
  const index = openR8Mapping(
    Buffer.from(`com.example.Cart -> a.b:
# {"id":"sourceFile","fileName":"Cart.kt"}
    1:5:void add(int):10:14 -> c
    6:9:void remove():20:20 -> c
      # {"id":"com.android.tools.r8.outlineCallsite","positions":{"1":3},"outline":"La/o;a()V"}
androidx.core.Outline -> a.o:
    1:2:void outline():0:0 -> a
      # {"id":"com.android.tools.r8.outline"}
`),
  );
  const file = "SourceFile";
  assert.deepEqual(
    translateR8(index, [
      { file, function: "a.b.c", line: 3, own: true },
      { file, function: "a.b.c", line: 7, own: true },
      { file, function: "a.o.a", line: 1, own: true },
      { file, function: "a.b.c", line: 7, own: true },
      { file, function: "a.b.c", own: true },
      { file, function: "x.y.z", line: 1, own: true },
    ]).map((frame) => [frame.file, frame.function, frame.line]),
    [
      ["Cart.kt", "com.example.Cart.add", 12],
      ["Cart.kt", "com.example.Cart.remove", 20],
      ["Cart.kt", "com.example.Cart.add", 12],
      ["Cart.kt", "com.example.Cart.add", undefined],
      [file, "x.y.z", 1],
    ],
  );
});

test("an exception class that R8 merged into another keeps its own name", () => {
  const index = openR8Mapping(
    Buffer.from(`com.example.Cart -> a.b:
# {"id":"sourceFile","fileName":"Cart.kt"}
    1:5:void com.example.CartException.<init>(java.lang.String):7:7 -> c
    1:5:void com.example.Checkout.pay():30 -> c
io.library.ParseException -> a.d:
`),
  );
  assert.deepEqual(
    translateR8Error(index, "a.d", [
      { file: "SourceFile", function: "a.b.c", line: 3, own: true },
    ]),
    {
      type: "com.example.CartException",
      stack: [
        {
          file: "Checkout.kt",
          function: "com.example.Checkout.pay",
          line: 30,
          own: true,
        },
      ],
    },
  );
});

test("a React Native error is translated with a source map that holds no source code", async () => {
  await using database = await openTestDatabase();
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "nazarbead-")));
  writeFileSync(
    join(directory, "cart.ts"),
    "export function readTotal(cart) {\n  return cart.total.amount;\n}\nglobalThis.readTotal = readTotal;\n",
  );
  const bundle = await rolldown({
    input: join(directory, "cart.ts"),
    cwd: directory,
  });
  const { output } = await bundle.generate({
    minify: { compress: true, mangle: true, codegen: true },
    sourcemap: "hidden",
  });
  const map = JSON.parse(output[0].map?.toString() ?? "{}") as {
    sources: Array<string>;
  };
  writeFileSync(
    join(directory, "index.android.bundle.map"),
    JSON.stringify({ ...map, sources: [join(directory, "cart.ts")] }),
  );
  const result = runCli(
    database,
    directory,
    "--app",
    "shop-app",
    "--version",
    version,
    "index.android.bundle.map",
  );
  assert.equal(result.status, 0, result.stderr);
  const [stored] = (
    await database.pool.query("select data from nazarbead.symbol_files")
  ).rows as Array<{ data: Uint8Array }>;
  const { gunzipSync } = await import("node:zlib");
  assert.equal(
    gunzipSync(stored?.data ?? new Uint8Array())
      .toString()
      .includes("cart.total"),
    false,
  );
  const { report } = await receive(database, {
    app: "shop-app",
    platform: "react-native",
    stack: [
      {
        file: "index.android.bundle",
        function: "readTotal",
        line: 1,
        column: output[0].code.indexOf(".amount") + 1,
      },
    ],
  });
  const [frame] = report?.stack ?? [];
  assert.deepEqual(
    [frame?.file, frame?.function, frame?.line, frame?.own],
    ["cart.ts", "readTotal", 2, true],
  );
});

test("without symbols, a native crash is stored, and builds of one bug share an issue", async () => {
  await using database = await openTestDatabase();
  const other = "11111111-5C18-331A-917E-2AA36B7BA5D5";
  const moved = crash.map((frame, index) =>
    index === 3 ? frame : { ...frame, function: `${other}+${index * 100}` },
  );
  const first = await receive(database, {
    app: "shop-ios",
    platform: "ios",
    type: "EXC_BREAKPOINT",
    stack: crash,
  });
  assert.deepEqual(first.report?.stack, crash);
  const second = await receive(database, {
    app: "shop-ios",
    platform: "ios",
    type: "EXC_BREAKPOINT",
    version: "3.3 (42)",
    stack: moved,
  });
  assert.equal(second.issue?.id, first.issue?.id);
  assert.equal(second.count, 2);

  const base: Report = {
    format: 1,
    app: "shop-android",
    platform: "android",
    version,
    type: "java.lang.IllegalStateException",
    message: "No item 3",
    stack: [],
    at: "",
    count: 1,
  };
  const minified = (name: string, line: number): Report => ({
    ...base,
    stack: [
      { file: "SourceFile", function: name, line, own: true },
      {
        file: "Looper.java",
        function: "android.os.Looper.loop",
        line: 317,
        own: false,
      },
    ],
  });
  assert.equal(
    getFingerprint(minified("a.b.c", 4)),
    getFingerprint(minified("q.x", 9)),
  );
  assert.notEqual(
    getFingerprint(minified("a.b.c", 4)),
    getFingerprint({ ...minified("a.b.c", 4), message: "closed" }),
  );
});

test("the latest 10 versions of each app and format are kept", async () => {
  await using database = await openTestDatabase();
  const data = gzipSync("{}");
  for (let build = 1; build <= 12; build++) {
    await database.storage.saveSymbols({
      app: "shop-app",
      version: `1 (${build})`,
      build: `1 (${build})`,
      format: "r8",
      data,
    });
  }

  await database.storage.saveSymbols({
    app: "shop-app",
    version: "1 (12)",
    build: "1 (12)",
    format: "source-map",
    data,
  });
  const { rows } = await database.pool.query(
    "select format, count(*)::int as count, min(created_at) as at from nazarbead.symbol_files group by 1 order by 1",
  );
  assert.deepEqual(
    rows.map(({ format, count }: { format: string; count: number }) => [
      format,
      count,
    ]),
    [
      ["r8", 10],
      ["source-map", 1],
    ],
  );
  assert.equal(
    await database.storage.loadSymbols?.("shop-app", "r8", "1 (2)"),
    null,
  );
  assert.ok(await database.storage.loadSymbols?.("shop-app", "r8", "1 (3)"));
});

test("the command explains what is wrong and never prints the database address", async () => {
  await using database = await openTestDatabase();
  assert.match(runCli(database, "/", "--app", "x").stderr, /^Usage:\s/u);
  const result = runCli(
    database,
    "/",
    "--app",
    "x",
    "--version",
    "1",
    fixture("r8/Shop.java"),
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /is not a dSYM/u);
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [
          cli,
          "symbols",
          "--app",
          "x",
          "--version",
          "1",
          fixture("r8/mapping.txt"),
        ],
        {
          env: { DATABASE_URL: "postgres://me:hunter2@localhost:1/x" },
          stdio: "pipe",
        },
      ),
    (error: Error) => !error.message.includes("hunter2"),
  );
});
