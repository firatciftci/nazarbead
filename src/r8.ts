import type { Buffer } from "node:buffer";
import type { Frame } from "./report.ts";

type Entry = { place: string; line?: number; isMoving: boolean };

type Range = {
  first: number;
  last: number;
  entries: Array<Entry>;
  isOutline: boolean;
  positions?: Record<string, number>;
  removals: Array<{ type: string; count: number }>;
};

type ClassBlock = {
  name: string;
  methods: Map<string, Array<Range>>;
  synthesized: Set<string>;
};

export type R8Index = {
  data: Buffer;
  classes: Map<string, { name: string; start: number; end: number }>;
  renamed: Map<string, string>;
};

const UNBOUNDED = Number.MAX_SAFE_INTEGER;
const NEWLINE = 10;
const HASH = 35;
const SPACE = 32;
const MEMBER =
  /^ {4}(?:(\d+):(\d+):)?\S+ ([^\s(]+)\([^)]*\)(?::(\d+))?(?::(\d+))? -> (\S+)$/u;
const LIBRARY =
  /^(?:java|javax|jdk|sun|libcore|dalvik|android|androidx|kotlin|kotlinx|com\.android|com\.google|com\.facebook\.(?:react|hermes|jni|soloader|yoga)|org\.(?:json|apache|chromium|jetbrains|intellij)|okhttp3|okio|retrofit2|io\.ktor|com\.squareup)\./u;

/** Notes where each class starts, so that a mapping of any size is read only in the places a stack needs. */
export function openR8Mapping(data: Buffer): R8Index {
  const classes: R8Index["classes"] = new Map();
  const renamed: R8Index["renamed"] = new Map();
  let current: { name: string; start: number; end: number } | undefined;
  for (let start = 0; start < data.length;) {
    const newline = data.indexOf(NEWLINE, start);
    const end = newline === -1 ? data.length : newline;
    const first = data[start];
    if (first !== SPACE && first !== HASH && end > start) {
      const [, name, target] =
        /^(\S+) -> (\S+):\s*$/u.exec(data.toString("utf8", start, end)) ?? [];
      if (name !== undefined && target !== undefined) {
        if (current !== undefined) {
          current.end = start;
        }

        current = { name, start, end: data.length };
        classes.set(target, current);
        renamed.set(name, target);
      }
    }

    start = end + 1;
  }

  return { data, classes, renamed };
}

function readClass(index: R8Index, target: string): ClassBlock | undefined {
  const found = index.classes.get(target);
  if (found === undefined) {
    return undefined;
  }

  const methods: ClassBlock["methods"] = new Map();
  const synthesized: ClassBlock["synthesized"] = new Set();
  let range: Range | undefined;
  let entry: Entry | undefined;
  let method = "";
  for (const line of index.data
    .toString("utf8", found.start, found.end)
    .split("\n")
    .slice(1)) {
    const match = MEMBER.exec(line);
    if (match !== null) {
      const [, first, last, name = "", start, end, renamed = ""] = match;
      const bounds = {
        first: Number(first ?? 0),
        last: Number(last ?? UNBOUNDED),
      };
      if (
        range === undefined ||
        method !== renamed ||
        first === undefined ||
        range.first !== bounds.first ||
        range.last !== bounds.last
      ) {
        range = { ...bounds, entries: [], isOutline: false, removals: [] };
        const ranges = methods.get(renamed);
        if (ranges === undefined) {
          methods.set(renamed, [range]);
        } else {
          ranges.push(range);
        }
      }

      method = renamed;
      entry = {
        place: name.includes(".") ? name : `${found.name}.${name}`,
        ...(start !== undefined && { line: Number(start) }),
        isMoving:
          end !== undefined &&
          Number(end) - Number(start) === bounds.last - bounds.first,
      };
      range.entries.push(entry);
    } else if (!line.trimStart().startsWith("#")) {
      range = undefined;
      entry = undefined;
      method = "";
    } else if (range !== undefined && entry !== undefined) {
      if (line.includes('r8.synthesized"')) {
        synthesized.add(entry.place);
      } else if (line.includes('r8.outline"')) {
        range.isOutline = true;
      } else if (line.includes('r8.outlineCallsite"')) {
        range.positions = (
          JSON.parse(line.slice(line.indexOf("{"))) as {
            positions: Record<string, number>;
          }
        ).positions;
      } else if (line.includes('r8.rewriteFrame"')) {
        const type = /"throws\(L([^;]+);\)"/u
          .exec(line)?.[1]
          ?.replaceAll("/", ".");
        const count = Number(
          /"removeInnerFrames\((\d+)\)"/u.exec(line)?.[1] ?? 0,
        );
        if (type !== undefined && count > 0) {
          range.removals.push({ type, count });
        }
      }
    }
  }

  return { name: found.name, methods, synthesized };
}

function readSourceFile(index: R8Index, name: string): string | undefined {
  const block = index.classes.get(index.renamed.get(name) ?? "");
  if (block === undefined) {
    return undefined;
  }

  const header = index.data.indexOf(NEWLINE, block.start) + 1;
  const comment = index.data.toString(
    "utf8",
    header,
    index.data.indexOf(NEWLINE, header),
  );
  const file = /^# \{"id":"sourceFile","fileName":"([^"]+)"\}/u.exec(
    comment,
  )?.[1];
  return file?.startsWith("R8$$") === true ? undefined : file;
}

/** R8 forgets the file of a class that it merged into another, so the language comes from the class's neighbors. */
function getFile(index: R8Index, name: string): string {
  const known = readSourceFile(index, name);
  if (known !== undefined) {
    return known;
  }

  const simple = (name.split(".").at(-1) ?? name).split("$", 1)[0] ?? name;
  if (simple.endsWith("Kt")) {
    return `${simple.slice(0, -2)}.kt`;
  }

  const folder = name.slice(0, name.lastIndexOf(".") + 1);
  const neighbors = folder === "" ? [] : index.renamed.keys();
  for (const neighbor of neighbors) {
    const file = neighbor.startsWith(folder)
      ? readSourceFile(index, neighbor)
      : undefined;
    if (file !== undefined) {
      return file.endsWith(".kt") ? `${simple}.kt` : `${simple}.java`;
    }
  }

  return `${simple}.java`;
}

function translateType(index: R8Index, type: string): string {
  return index.classes.get(type)?.name ?? type;
}

export function translateR8(
  index: R8Index,
  stack: Array<Frame>,
  type?: string,
): Array<Frame> {
  const blocks = new Map<string, ClassBlock | undefined>();
  const frames: Array<Frame> = [];
  let outlined: number | undefined;
  for (const [position, frame] of stack.entries()) {
    const split = frame.function?.lastIndexOf(".") ?? -1;
    const target = frame.function?.slice(0, split) ?? "";
    if (!blocks.has(target)) {
      blocks.set(target, readClass(index, target));
    }

    const block = blocks.get(target);
    if (block === undefined || frame.function === undefined) {
      frames.push(frame);
      outlined = undefined;
      continue;
    }

    const method = frame.function.slice(split + 1);
    const ranges = block.methods.get(method) ?? [];
    let line = frame.line ?? 0;
    const find = (): Range | undefined =>
      ranges.find(
        ({ first, last }) =>
          first <= line && line <= last && last !== UNBOUNDED,
      ) ?? ranges.find(({ last }) => last === UNBOUNDED);
    let range = find();
    if (range?.isOutline === true) {
      outlined = line;
      continue;
    }

    const moved =
      outlined === undefined ? undefined : range?.positions?.[String(outlined)];
    outlined = undefined;
    if (moved !== undefined) {
      line = moved;
      range = find();
    }

    const chosen = range ?? ranges[0];
    let entries = range?.entries ??
      chosen?.entries.slice(-1) ?? [
        { place: `${block.name}.${method}`, isMoving: false },
      ];
    if (position === 0 && range !== undefined) {
      const removal = range.removals.findLast((entry) => entry.type === type);
      entries = entries.slice(
        Math.min(removal?.count ?? 0, entries.length - 1),
      );
    }

    for (const entry of entries) {
      const name = entry.place.slice(0, entry.place.lastIndexOf("."));
      const original =
        range === undefined
          ? undefined
          : entry.line === undefined
            ? line
            : entry.line + (entry.isMoving ? line - range.first : 0);
      if (!block.synthesized.has(entry.place) || stack.length === 1) {
        frames.push({
          file: getFile(index, name),
          function: entry.place,
          ...(original !== undefined && original !== 0 && { line: original }),
          own: !LIBRARY.test(`${name}.`),
        });
      }
    }
  }

  return frames.length === 0 ? stack : frames;
}

/**
Android leaves an exception's own constructors out of its stack unless R8 inlined them.
They name the exception even when R8 merged its class into another one.
*/
export function translateR8Error(
  index: R8Index,
  type: string,
  stack: Array<Frame>,
): { type: string; stack: Array<Frame> } {
  const translated = {
    type: translateType(index, type),
    stack: translateR8(index, stack, translateType(index, type)),
  };
  const start = translated.stack.findIndex(
    (frame) => !/(?:Exception|Error)\.<init>$/u.test(frame.function ?? ""),
  );
  const name = translated.stack[start - 1]?.function;
  return name === undefined
    ? translated
    : {
        type: name.slice(0, -".<init>".length),
        stack: translated.stack.slice(start),
      };
}
