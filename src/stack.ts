import type { Cause, Frame } from "./report.ts";
import { cleanText } from "./clean.ts";
import { LIMITS } from "./report.ts";

const LOCATION = /^(.*?)(?::(\d+))?(?::(\d+))?$/u;
const CHROMIUM =
  /^\s*at (?:(.+?) \()?((?:address at |[\w.-]+\.(?:js)?bundle:|[a-z][a-z\d+.-]*:|\/|[a-z]:\\|<anonymous>|native|index ).*?)\)?$/iu;
const GECKO =
  /^(.*?)@((?:address at |[\w.-]+\.(?:js)?bundle:|[a-z][a-z\d+.-]*:|\/|\[native code\]).*)$/iu;

function readFrame(name: string | undefined, location: string): Frame | null {
  const target =
    /^address at (.+)$/u.exec(location)?.[1] ??
    /\((\S+:\d+:\d+)\)$/u.exec(location)?.[1] ??
    location;
  const [, file, first, second] = LOCATION.exec(target) ?? [];
  if (
    file === undefined ||
    file === "" ||
    /^(?:<anonymous>|native|\[native code\]|index )/u.test(file)
  ) {
    return null;
  }

  const called = name
    ?.replace(/^(?:async |new )+/u, "")
    .replace(/ \[as [^\]]+\]$/u, "")
    .replace(
      /^(?:Object|Module|global code|module code|eval code)\.?(?:<anonymous>)?$/u,
      "",
    )
    .replace(/\/<+$/u, "");

  return {
    file: file.replace(/[?#].*$/u, ""),
    ...(called !== undefined &&
      called !== "" &&
      called !== "<anonymous>" && { function: called.slice(0, LIMITS.text) }),
    ...(first !== undefined && { line: Number(first) }),
    ...(second !== undefined && { column: Number(second) }),
  };
}

export function parseStack(stack: string): Array<Frame> {
  const frames: Array<Frame> = [];
  for (const line of stack.split("\n", 400)) {
    if (line.length > 2000) {
      continue;
    }

    const match = CHROMIUM.exec(line) ?? GECKO.exec(line.trim());
    const frame =
      match?.[2] === undefined ? null : readFrame(match[1], match[2]);
    if (frame === null) {
      continue;
    }

    frames.push(frame);
    if (frames.length === LIMITS.frames) {
      break;
    }
  }

  return frames;
}

function describe(error: unknown): Cause {
  if (typeof error === "object" && error !== null && "message" in error) {
    const { name, message, stack, constructor } = error as {
      name?: unknown;
      message: unknown;
      stack?: unknown;
      constructor?: { name?: unknown };
    };
    const type =
      name === "Error" || typeof name !== "string" ? constructor?.name : name;
    return {
      type: (typeof type === "string" && type.length > 2
        ? type
        : "Error"
      ).slice(0, 128),
      message: cleanText(String(message).slice(0, LIMITS.message * 4)).slice(
        0,
        LIMITS.message,
      ),
      stack:
        typeof stack === "string"
          ? parseStack(stack.replace(String(message), ""))
          : [],
    };
  }

  let message: string;
  try {
    const json: unknown =
      typeof error === "string" ? error : JSON.stringify(error);
    message = typeof json === "string" ? json : String(error);
  } catch {
    message = String(error);
  }

  return {
    type: "NonError",
    message: cleanText(message.slice(0, LIMITS.message * 4)).slice(
      0,
      LIMITS.message,
    ),
    stack: [],
  };
}

export function describeError(
  error: unknown,
): Cause & { causes?: Array<Cause> } {
  const causes: Array<Cause> = [];
  let current: unknown = error;
  while (causes.length < LIMITS.causes) {
    current = (current as { cause?: unknown } | null | undefined)?.cause;
    if (current === undefined || current === null) {
      break;
    }

    causes.push(describe(current));
  }

  return { ...describe(error), ...(causes.length > 0 && { causes }) };
}
