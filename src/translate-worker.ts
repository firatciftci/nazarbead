import type { TraceMap } from "@jridgewell/trace-mapping";
import { FlattenMap, originalPositionFor } from "@jridgewell/trace-mapping";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, posix, relative, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parentPort } from "node:worker_threads";
import { gunzipSync } from "node:zlib";
import type { AppleIndex } from "./apple.ts";
import type { R8Index } from "./r8.ts";
import type { Frame } from "./report.ts";
import type { SymbolFormat } from "./storage.ts";
import { findAppleFrames, openAppleTable, readAppleAddress } from "./apple.ts";
import { openR8Mapping, translateR8Error } from "./r8.ts";

export type TranslateRequest = {
  id: number;
  isBrowser: boolean;
  type: string;
  stack: Array<Frame>;
  mapsDirectory: string | null;
  symbols: { app: string; version: string; format: SymbolFormat } | null;
};

export type Translated = { type: string; stack: Array<Frame> };

export type SymbolKey = { app: string; build: string; format: SymbolFormat };

export type WorkerRequest =
  | TranslateRequest
  | { loaded: string; data: Uint8Array | null };

export type WorkerResponse =
  | ({ id: number } & Translated)
  | { load: string; key: SymbolKey };

const MAX_MAPS = 20;
const MAX_SYMBOLS = 3;
const MISSING_FOR = 60_000;
const maps = new Map<string, Promise<TraceMap | null>>();

async function loadMap(path: string): Promise<TraceMap | null> {
  const known = maps.get(path);
  if (known !== undefined) {
    maps.delete(path);
    maps.set(path, known);
    return known;
  }

  const loading = readFile(path, "utf8")
    .then((json) => FlattenMap(json))
    .catch(() => null);
  maps.set(path, loading);
  const oldest = maps.keys().next();
  if (maps.size > MAX_MAPS && oldest.done !== true) {
    maps.delete(oldest.value);
  }

  return loading;
}

function getMapPath(
  file: string,
  { isBrowser, mapsDirectory }: TranslateRequest,
): string | null {
  if (!isBrowser) {
    return file.startsWith("file://")
      ? `${fileURLToPath(file)}.map`
      : file.startsWith(sep)
        ? `${file}.map`
        : null;
  }

  if (mapsDirectory === null || !URL.canParse(file)) {
    return null;
  }

  const path = posix.normalize(decodeURIComponent(new URL(file).pathname));
  return path.includes("..") ? null : join(mapsDirectory, `${path}.map`);
}

function cleanSource(source: string): string {
  return source
    .replace(/^webpack:\/\/next\//u, "node_modules/next/")
    .replace(/^(?:\w+:\/\/)?(?:\.{0,2}\/)+(?:\[project\]\/)?/u, "")
    .replace(
      /^.*node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?/u,
      "node_modules/",
    )
    .replace(/[?#].*$/u, "");
}

function describeLocalFile(frame: Frame): Frame {
  const path = frame.file.startsWith("file://")
    ? fileURLToPath(frame.file)
    : frame.file;
  if (!isAbsolute(path)) {
    return frame;
  }

  const file = cleanSource(relative(process.cwd(), path));
  return { ...frame, file, own: !file.startsWith("node_modules/") };
}

async function translate(request: TranslateRequest): Promise<Array<Frame>> {
  const names: Array<string | undefined> = [];
  const frames: Array<Frame> = [];
  for (const frame of request.stack) {
    const path = getMapPath(frame.file, request);
    const map =
      path === null || frame.line === undefined ? null : await loadMap(path);
    const found =
      map === null || frame.line === undefined
        ? null
        : originalPositionFor(map, {
            line: frame.line,
            column: Math.max((frame.column ?? 1) - 1, 0),
          });
    if (found === null || found.source === null) {
      names.push(undefined);
      frames.push(request.isBrowser ? frame : describeLocalFile(frame));
      continue;
    }

    const file = cleanSource(found.source);
    names.push(found.name ?? undefined);
    frames.push({
      file,
      line: found.line,
      column: found.column + 1,
      own:
        !file.startsWith("node_modules/") && !file.startsWith(".svelte-kit/"),
      ...(!request.isBrowser &&
        frame.function !== undefined && { function: frame.function }),
    });
  }

  for (const [index, frame] of frames.entries()) {
    const name = names[index + 1];
    if (name !== undefined && request.isBrowser && frame.own !== undefined) {
      frame.function = name;
    }
  }

  return frames;
}

type Symbols =
  | { format: "apple"; table: AppleIndex }
  | { format: "r8"; mapping: R8Index }
  | { format: "source-map"; map: TraceMap };

const symbols = new Map<string, Promise<Symbols | null>>();
const present = new Set<string>();
const loading = new Map<string, (data: Uint8Array | null) => void>();

function openSymbols(format: SymbolFormat, data: Uint8Array): Symbols {
  const content = gunzipSync(data);
  switch (format) {
    case "apple": {
      return { format, table: openAppleTable(content.toString()) };
    }
    case "r8": {
      return { format, mapping: openR8Mapping(content) };
    }
    case "source-map": {
      return { format, map: FlattenMap(content.toString()) };
    }
  }
}

async function loadSymbols(key: SymbolKey): Promise<Symbols | null> {
  const name = JSON.stringify([key.app, key.format, key.build]);
  const known = symbols.get(name);
  symbols.delete(name);
  if (known !== undefined) {
    symbols.set(name, known);
    if (present.delete(name)) {
      present.add(name);
    }

    return known;
  }

  const { promise, resolve } = Promise.withResolvers<Uint8Array | null>();
  loading.set(name, resolve);
  parentPort?.postMessage({ load: name, key } satisfies WorkerResponse);
  const opened = promise
    .then((data) => (data === null ? null : openSymbols(key.format, data)))
    .catch(() => null)
    .then((found) => {
      if (found === null) {
        setTimeout(() => symbols.delete(name), MISSING_FOR).unref();
      } else {
        const excess = [...present].slice(0, 1 - MAX_SYMBOLS);
        for (const oldest of excess) {
          present.delete(oldest);
          symbols.delete(oldest);
        }

        present.add(name);
      }

      return found;
    });
  symbols.set(name, opened);
  return opened;
}

async function translateNative({
  type,
  stack,
  symbols: file,
}: TranslateRequest): Promise<Translated> {
  if (file === null) {
    return { type, stack };
  }

  const { app, version, format } = file;
  if (format === "apple") {
    const frames: Array<Frame> = [];
    for (const [index, frame] of stack.entries()) {
      const address = frame.own === true ? readAppleAddress(frame) : null;
      const found =
        address === null
          ? null
          : await loadSymbols({ app, build: address.build, format });
      frames.push(
        ...(address === null || found?.format !== "apple"
          ? [frame]
          : findAppleFrames(
              found.table,
              frame,
              address.offset - (index === 0 ? 0 : 1),
            )),
      );
    }

    return { type, stack: frames };
  }

  const found = await loadSymbols({ app, build: version, format });
  if (found?.format === "r8") {
    return translateR8Error(found.mapping, type, stack);
  }

  return {
    type,
    stack:
      found?.format === "source-map"
        ? stack.map((frame) => translateBundleFrame(found.map, frame))
        : stack,
  };
}

function translateBundleFrame(map: TraceMap, frame: Frame): Frame {
  const found =
    frame.line === undefined
      ? null
      : originalPositionFor(map, {
          line: frame.line,
          column: frame.column ?? 0,
        });
  if (found === null || found.source === null) {
    return frame;
  }

  const called = frame.function ?? found.name;
  return {
    file: found.source.replace(/^\//u, ""),
    ...(called !== null && { function: called }),
    line: found.line,
    column: found.column + 1,
    own: !found.source.startsWith("/"),
  };
}

parentPort?.on("message", (request: WorkerRequest) => {
  if ("loaded" in request) {
    loading.get(request.loaded)?.(request.data);
    loading.delete(request.loaded);
    return;
  }

  void (
    request.symbols === null
      ? translate(request).then((stack) => ({ type: request.type, stack }))
      : translateNative(request)
  )
    .catch(() => ({ type: request.type, stack: request.stack }))
    .then((translated) =>
      parentPort?.postMessage({
        id: request.id,
        ...translated,
      } satisfies WorkerResponse),
    );
});
