export type Platform =
  | "browser"
  | "node"
  | "worker"
  | "ios"
  | "android"
  | "react-native"
  | "other";

export type Frame = {
  file: string;
  function?: string;
  line?: number;
  column?: number;
  own?: boolean;
};

export type Cause = { type: string; message: string; stack: Array<Frame> };

export type Report = {
  format: 1;
  app: string;
  platform: Platform;
  version: string;
  type: string;
  message: string;
  stack: Array<Frame>;
  at: string;
  count: number;
  causes?: Array<Cause>;
  path?: string;
  system?: string;
  group?: string;
};

export const LIMITS = {
  body: 32_768,
  example: 16_384,
  frames: 50,
  causes: 4,
  message: 1000,
  text: 300,
} as const;

const PLATFORMS: ReadonlySet<unknown> = new Set<Platform>([
  "browser",
  "node",
  "worker",
  "ios",
  "android",
  "react-native",
  "other",
]);

type Fields = Record<string, unknown>;

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(
  value: unknown,
  length: number = LIMITS.text,
): string | undefined {
  return typeof value === "string" && value !== ""
    ? value.replaceAll("\0", "").slice(0, length)
    : undefined;
}

function position(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function defined<T extends Fields>(fields: T) {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as { [K in keyof T]: Exclude<T[K], undefined> };
}

function readStack(value: unknown): Array<Frame> {
  if (!Array.isArray(value)) {
    return [];
  }

  const frames: Array<Frame> = [];
  for (const entry of value.slice(0, LIMITS.frames)) {
    if (!isFields(entry)) {
      continue;
    }

    const file = text(entry["file"]);
    if (file === undefined) {
      continue;
    }

    frames.push(
      defined({
        file,
        function: text(entry["function"]),
        line: position(entry["line"]),
        column: position(entry["column"]),
        own: typeof entry["own"] === "boolean" ? entry["own"] : undefined,
      }) as Frame,
    );
  }

  return frames;
}

/** Reads one report from untrusted input, or returns `null` when it isn't one. */
export function readReport(value: unknown, now = Date.now()): Report | null {
  if (!isFields(value) || value["format"] !== 1) {
    return null;
  }

  const app = text(value["app"], 64);
  const version = text(value["version"], 64);
  const type = text(value["type"], 128);
  if (
    app === undefined ||
    version === undefined ||
    type === undefined ||
    !PLATFORMS.has(value["platform"])
  ) {
    return null;
  }

  const sent =
    typeof value["at"] === "string" ? Date.parse(value["at"]) : Number.NaN;
  const oldest = now - 30 * 86_400_000;
  const causes = Array.isArray(value["causes"])
    ? value["causes"]
        .slice(0, LIMITS.causes)
        .filter(isFields)
        .map((cause) => ({
          type: text(cause["type"], 128) ?? "Error",
          message: text(cause["message"], LIMITS.message) ?? "",
          stack: readStack(cause["stack"]),
        }))
    : [];

  return defined({
    format: 1,
    app,
    platform: value["platform"] as Platform,
    version,
    type,
    message: text(value["message"], LIMITS.message) ?? "",
    stack: readStack(value["stack"]),
    at: new Date(sent >= oldest && sent <= now ? sent : now).toISOString(),
    count: Math.min(Math.max(position(value["count"]) ?? 1, 1), 1000),
    causes: causes.length > 0 ? causes : undefined,
    path: text(value["path"]),
    system: text(value["system"]),
    group: text(value["group"], 128),
  }) as Report;
}
