import type { Frame } from "./report.ts";
import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parentPort } from "node:worker_threads";

export type TranslateRequest = {
  id: number;
  isBrowser: boolean;
  stack: Array<Frame>;
  mapsDirectory: string | null;
};

const MAX_MAPS = 20;
const maps = new Map<string, Promise<TraceMap | null>>();

function loadMap(path: string): Promise<TraceMap | null> {
  const known = maps.get(path);
  if (known !== undefined) {
    maps.delete(path);
    maps.set(path, known);
    return known;
  }

  const loading = readFile(path, "utf8")
    .then((json) => new TraceMap(json))
    .catch(() => null);
  maps.set(path, loading);
  const oldest = maps.keys().next();
  if (maps.size > MAX_MAPS && oldest.done !== true) {
    maps.delete(oldest.value);
  }

  return loading;
}

function getMapPath(file: string, { isBrowser, mapsDirectory }: TranslateRequest): string | null {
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
    .replace(/^(?:\w+:\/\/)?(?:\.{0,2}\/)+/u, "")
    .replace(/^.*node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?/u, "node_modules/")
    .replace(/[?#].*$/u, "");
}

function describeLocalFile(frame: Frame): Frame {
  const path = frame.file.startsWith("file://") ? fileURLToPath(frame.file) : frame.file;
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
    const map = path === null || frame.line === undefined ? null : await loadMap(path);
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
      own: !file.startsWith("node_modules/") && !file.startsWith(".svelte-kit/"),
      ...(request.isBrowser || frame.function === undefined ? {} : { function: frame.function }),
    });
  }

  for (const [index, frame] of frames.entries()) {
    const name = names[index + 1];
    if (request.isBrowser && frame.own !== undefined && name !== undefined) {
      frame.function = name;
    }
  }

  return frames;
}

parentPort?.on("message", (request: TranslateRequest) => {
  void translate(request)
    .catch(() => request.stack)
    .then((stack) => parentPort?.postMessage({ id: request.id, stack }));
});
