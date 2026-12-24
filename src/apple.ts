import type { Frame } from "./report.ts";
import { sourcePath } from "./paths.ts";

/**
Functions and lines of one binary, by offset into its text segment.
`nodes` holds four numbers per place: name, file + 1, line, and the place it was inlined into + 1.
`ranges` holds two numbers per range: the distance from the previous start, and the place + 1.
*/
export type AppleTable = {
  uuid: string;
  names: Array<string>;
  files: Array<string>;
  nodes: Array<number>;
  ranges: Array<number>;
};

type Row = { start: number; end: number; file: string | null; line: number };
type Inlined = { start: number; end: number; name: string; rows: Array<Row> };
type Place = { name: string; file: string | null; line: number };

const LINE = /^( *)0x([\da-f]+) \( *0x([\da-f]+)\) (.*)$/u;
const FAILURE = "Swift runtime failure: ";
const NOT_SOURCE = /(?:^|\/)(?:<[^/]*>|@__swiftmacro_[^/]*)$/u;

function readRow(start: number, end: number, text: string, root: string): Row {
  const split = text.lastIndexOf(":");
  const path = text.slice(0, split);
  return {
    start,
    end,
    file: NOT_SOURCE.test(path) ? null : sourcePath(path, root),
    line: Number(text.slice(split + 1)),
  };
}

function getName(text: string): string {
  return text
    .replace(/ \[[^\]]*\]\s*$/u, "")
    .replace(/^(?:generic )?(?:partial )?speciali[sz]ed /u, "");
}

function findRow(rows: Array<Row>, start: number): Row | undefined {
  let found: Row | undefined;
  for (const row of rows) {
    if (
      row.start <= start &&
      start < row.end &&
      (found === undefined || row.start >= found.start)
    ) {
      found = row;
    }
  }

  return found;
}

/** Finds where `start` is, from the innermost inlined function outward. */
function getPlaces(
  start: number,
  name: string,
  rows: Array<Row>,
  inlined: Array<Inlined>,
): Array<Place> {
  const levels = [{ name, rows, call: undefined as Row | undefined }];
  const active = inlined
    .filter((entry) => entry.start <= start && start < entry.end)
    .toSorted(
      (left, right) => right.end - right.start - (left.end - left.start),
    );
  for (const entry of active) {
    const call = entry.rows.findIndex(
      (row) => row.start === entry.start && row.end === entry.end,
    );
    levels.push({
      name: entry.name,
      rows: entry.rows.toSpliced(call, call === -1 ? 0 : 1),
      call: entry.rows[call],
    });
  }

  const places: Array<Place> = [];
  for (const [index, level] of levels.entries()) {
    const inner = levels[index + 1];
    const row = inner === undefined ? findRow(level.rows, start) : inner.call;
    const isKnown = row !== undefined && row.file !== null && row.line > 0;
    if (!isKnown && index !== 0 && !level.name.startsWith(FAILURE)) {
      continue;
    }

    const near = isKnown
      ? row
      : index === 0
        ? (rows.findLast(
            (entry) => entry.file !== null && entry.start <= start,
          ) ?? rows.find(({ file }) => file !== null))
        : undefined;
    places.push({
      name: level.name,
      file: near?.file ?? null,
      line: isKnown ? row.line : 0,
    });
  }

  return places;
}

/** Reads the output of Apple's `symbols -arch all -fullSourcePath -inlineFrames`. */
export async function readAppleSymbols(
  lines: AsyncIterable<string>,
  root: string,
): Promise<Array<AppleTable>> {
  const tables: Array<AppleTable> = [];
  const indexes = {
    names: new Map<string, number>(),
    files: new Map<string, number>(),
    nodes: new Map<string, number>(),
  };
  let table: AppleTable | undefined;
  let text = 0;
  let isCode = false;
  let last = 0;
  let lastNode = 0;
  let symbol: Inlined | undefined;
  let inlined: Array<Inlined> = [];

  function intern(kind: "names" | "files", value: string): number {
    const known = indexes[kind].get(value);
    if (known !== undefined) {
      return known;
    }

    const index = table?.[kind].length ?? 0;
    table?.[kind].push(value);
    indexes[kind].set(value, index);
    return index;
  }

  function addRange(start: number, node: number): void {
    if (node === lastNode) {
      return;
    }

    table?.ranges.push(start - last, node);
    last = start;
    lastNode = node;
  }

  function finish(): void {
    if (symbol === undefined || table === undefined) {
      return;
    }

    const { start, end, name, rows } = symbol;
    const edges = new Set([start]);
    for (const range of [...rows, ...inlined]) {
      edges.add(range.start);
      edges.add(range.end);
    }

    const steps = [...edges]
      .filter((value) => value >= start && value < end)
      .toSorted((left, right) => left - right);
    for (const edge of steps) {
      let node = 0;
      for (const place of getPlaces(edge, name, rows, inlined)) {
        const values = [
          intern("names", place.name),
          place.file === null ? 0 : intern("files", place.file) + 1,
          place.line,
          node,
        ];
        const key = values.join(",");
        const known = indexes.nodes.get(key);
        if (known === undefined) {
          table.nodes.push(...values);
        }

        node = known ?? table.nodes.length / 4;
        indexes.nodes.set(key, node);
      }

      addRange(edge - text, node);
    }

    addRange(end - text, 0);
    symbol = undefined;
    inlined = [];
  }

  for await (const line of lines) {
    const uuid = /^ {4}([\dA-F]{8}(?:-[\dA-F]{4}){3}-[\dA-F]{12}) /u.exec(
      line,
    )?.[1];
    if (uuid !== undefined) {
      finish();
      table = { uuid, names: [], files: [], nodes: [], ranges: [] };
      tables.push(table);
      for (const index of Object.values(indexes)) {
        index.clear();
      }

      last = 0;
      lastNode = 0;
      isCode = false;
      continue;
    }

    const match = LINE.exec(line);
    if (match === null) {
      continue;
    }

    const depth = match[1]?.length;
    const start = Number.parseInt(match[2] ?? "", 16);
    const end = start + Number.parseInt(match[3] ?? "", 16);
    const rest = match[4] ?? "";
    if (depth === 8 || depth === 12) {
      finish();
      if (rest.startsWith("__TEXT SEGMENT")) {
        text = start;
      }

      isCode = rest.startsWith("__TEXT __text");
    } else if (isCode && depth === 16) {
      finish();
      symbol = { start, end, name: getName(rest), rows: [] };
    } else if (isCode && depth === 20) {
      if (rest.trimEnd().endsWith("]")) {
        inlined.push({ start, end, name: getName(rest), rows: [] });
      } else {
        symbol?.rows.push(readRow(start, end, rest, root));
      }
    } else if (isCode && depth === 24) {
      inlined.at(-1)?.rows.push(readRow(start, end, rest, root));
    }
  }

  finish();
  return tables.filter(({ ranges }) => ranges.length > 0);
}

export type AppleIndex = AppleTable & { starts: Uint32Array };

export function openAppleTable(json: string): AppleIndex {
  const table = JSON.parse(json) as AppleTable;
  const starts = new Uint32Array(table.ranges.length / 2);
  let start = 0;
  for (let index = 0; index < starts.length; index++) {
    start += table.ranges[index * 2] ?? 0;
    starts[index] = start;
  }

  return { ...table, starts };
}

/** Splits "<binary UUID>+<offset>" into its parts. */
export function readAppleAddress(
  frame: Frame,
): { build: string; offset: number } | null {
  const [, build, offset] =
    /^([\dA-F]{8}(?:-[\dA-F]{4}){3}-[\dA-F]{12})\+(\d+)$/iu.exec(
      frame.function ?? "",
    ) ?? [];
  return build === undefined
    ? null
    : { build: build.toUpperCase(), offset: Number(offset) };
}

export function findAppleFrames(
  table: AppleIndex,
  frame: Frame,
  offset: number,
): Array<Frame> {
  let low = 0;
  let high = table.starts.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((table.starts[middle] ?? 0) <= offset) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }

  const frames: Array<Frame> = [];
  let node = low === 0 ? 0 : (table.ranges[low * 2 - 1] ?? 0);
  while (node !== 0) {
    const [name = 0, file = 0, line = 0, outer = 0] = table.nodes.slice(
      node * 4 - 4,
      node * 4,
    );
    const path = file === 0 ? undefined : table.files[file - 1];
    const called = table.names[name] ?? "";
    frames.push({
      file: path?.replace(/^\//u, "") ?? frame.file,
      function: called.slice(0, 300),
      ...(line !== 0 && { line }),
      own:
        !called.startsWith(FAILURE) &&
        path?.startsWith("/") !== true &&
        frame.own === true,
    });
    node = outer;
  }

  return frames.length === 0 ? [frame] : frames;
}
