#!/usr/bin/env node
import type * as Postgres from "pg";
import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { gzip } from "node:zlib";
import type { SymbolFile } from "./postgres.ts";
import { readAppleSymbols } from "./apple.ts";
import { sourcePath } from "./paths.ts";
import { createPostgresStorage } from "./postgres.ts";

const USAGE = `Usage:
  nazarbead symbols --app <name> --version <version> <dSYM | mapping.txt | file.map>...
    Saves the files that translate crashes from one build of an app. Run it from the app's root folder, so that file names are stored relative to it.

  nazarbead mcp [--write]
    Lets an agent on this computer read errors over MCP, and with --write also change their state.

Both use the database at DATABASE_URL.`;

type SourceMap = {
  version: number;
  sources?: Array<string | null>;
  names?: Array<string>;
  mappings?: string;
};

type Build = Pick<SymbolFile, "build" | "format"> & {
  content: string | Uint8Array;
};

async function readDsym(path: string): Promise<Array<Build>> {
  const tool = spawn(
    "symbols",
    ["-arch", "all", "-fullSourcePath", "-inlineFrames", path],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const failed = new Promise<never>((_, reject) => {
    tool.on("error", () =>
      reject(
        new Error("Apple's symbols tool is missing. It comes with Xcode."),
      ),
    );
  });
  const tables = await Promise.race([
    failed,
    readAppleSymbols(createInterface({ input: tool.stdout }), process.cwd()),
  ]);
  return tables.map((table) => ({
    build: table.uuid,
    format: "apple",
    content: JSON.stringify(table),
  }));
}

async function readSourceMap(
  path: string,
  version: string,
): Promise<Array<Build>> {
  const map = JSON.parse(await readFile(path, "utf8")) as SourceMap;
  if (map.sources === undefined || map.mappings === undefined) {
    throw new Error(`${path} is not a source map with a list of sources.`);
  }

  const content = JSON.stringify({
    version: 3,
    names: map.names ?? [],
    sources: map.sources.map((source) =>
      source === null ? null : sourcePath(source, process.cwd()),
    ),
    mappings: map.mappings,
  });
  return [{ build: version, format: "source-map", content }];
}

async function isMapping(path: string): Promise<boolean> {
  const lines = createInterface({ input: createReadStream(path) });
  for await (const line of lines) {
    if (line.trim() !== "" && !line.startsWith("#")) {
      return / -> \S+:$/u.test(line);
    }
  }

  return false;
}

async function read(path: string, version: string): Promise<Array<Build>> {
  if (/\.dSYM\/?$/u.test(path)) {
    return readDsym(path);
  }

  if (path.endsWith(".map")) {
    return readSourceMap(path, version);
  }

  if (await isMapping(path)) {
    return [{ build: version, format: "r8", content: await readFile(path) }];
  }

  throw new Error(`${path} is not a dSYM, an R8 mapping, or a source map.`);
}

async function loadPostgres(): Promise<typeof Postgres> {
  try {
    return await import("pg");
  } catch {
    const path = createRequire(join(process.cwd(), "package.json")).resolve(
      "pg",
    );
    return (await import(pathToFileURL(path).href)) as typeof Postgres;
  }
}

async function saveSymbols(
  paths: Array<string>,
  app: string,
  version: string,
  connectionString: string,
): Promise<void> {
  const { default: pg } = await loadPostgres();
  const client = new pg.Client({ connectionString });
  const storage = createPostgresStorage(client);
  const found = await Promise.all(
    paths.map(async (path) => read(path, version)),
  );
  const builds = found.flat();
  if (builds.length === 0) {
    throw new Error("No symbols found.");
  }

  await client.connect();
  try {
    for (const { build, format, content } of builds) {
      const data = await promisify(gzip)(content);
      await storage.saveSymbols({ app, version, build, format, data });
      console.log(
        `Saved ${format} symbols of ${app} ${version}, ${build}: ${Math.ceil(data.byteLength / 1024)} KB`,
      );
    }
  } finally {
    await client.end();
  }
}

async function serveErrors(
  connectionString: string,
  canWrite: boolean,
): Promise<void> {
  const [{ default: pg }, { serveStdio }, { createErrorServer }] =
    await Promise.all([
      loadPostgres(),
      import("@modelcontextprotocol/server/stdio"),
      import("./mcp.ts"),
    ]).catch(() => {
      throw new Error(
        "Install pg and @modelcontextprotocol/server in this project first.",
      );
    });
  const pool = new pg.Pool({ connectionString, max: 2 });
  pool.on("error", (error) => console.error(error.message));
  if (!canWrite) {
    pool.on(
      "connect",
      (client) => void client.query("set default_transaction_read_only = on"),
    );
  }

  const storage = createPostgresStorage(pool);
  serveStdio(() => {
    const server = createErrorServer({
      storage,
      ...(canWrite && { writer: "agent" }),
    });
    server.server.onclose = () => void pool.end();
    return server;
  });
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      app: { type: "string" },
      version: { type: "string" },
      write: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, ...paths] = positionals;
  const databaseUrl = process.env.DATABASE_URL ?? "";
  if (values.help === true) {
    console.log(USAGE);
  } else if (command !== "mcp" && command !== "symbols") {
    throw new Error(USAGE);
  } else if (databaseUrl === "") {
    throw new Error("Set DATABASE_URL to the database that nazarbead uses.");
  } else if (command === "mcp") {
    await serveErrors(databaseUrl, values.write === true);
  } else if (
    values.app === undefined ||
    values.version === undefined ||
    paths.length === 0
  ) {
    throw new Error(USAGE);
  } else {
    await saveSymbols(paths, values.app, values.version, databaseUrl);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
