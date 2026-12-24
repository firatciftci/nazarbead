import { createHash } from "node:crypto";
import type { Frame, Report } from "./report.ts";

export const GROUPING_VERSION = 1;
const FRAMES = 5;

export function normalizeMessage(message: string): string {
  return message
    .replaceAll(/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/giu, "<id>")
    .replaceAll(/"[^"\n]*"|'[^'\n]*'|`[^`\n]*`|“[^”\n]*”/gu, "<value>")
    .replaceAll(/\b0x[\da-f]+\b/giu, "<number>")
    .replaceAll(/\d+(?:[.,]\d+)*/gu, "<number>")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .slice(0, 300);
}

/** Recognizes names that change with every build: untranslated addresses, and names shortened by R8. */
function isUnstable({ file, function: called }: Frame): boolean {
  return (
    /^[\da-f][\da-f-]{7,}\+\d+$/iu.test(called ?? "") ||
    /^(?:SourceFile|Unknown Source|r8-map-id-\w+)$/u.test(file)
  );
}

function describeUnstable(stack: Array<Frame>): Array<string> {
  const steps: Array<string> = [];
  const nearest = stack.slice(0, FRAMES * 2);
  for (const frame of nearest) {
    const step = !isUnstable(frame)
      ? `${frame.file}|${frame.function ?? ""}`
      : /\+\d+$/u.test(frame.function ?? "")
        ? frame.file
        : "";
    if (step !== steps.at(-1)) {
      steps.push(step);
    }
  }

  return steps;
}

export function getFingerprint(report: Report): string {
  const all = report.stack.filter((frame) => frame.own === true);
  const own = all.filter((frame) => !isUnstable(frame)).slice(0, FRAMES);
  const parts =
    report.group !== undefined
      ? ["group", report.group]
      : own.length === 0
        ? [
            report.type,
            normalizeMessage(report.message),
            ...(all.length === 0 ? [] : describeUnstable(report.stack)),
          ]
        : [
            report.type,
            ...own.map((frame) => `${frame.file}|${frame.function ?? ""}`),
            ...(own[0]?.function === undefined
              ? [normalizeMessage(report.message)]
              : []),
          ];

  return createHash("sha256")
    .update([GROUPING_VERSION, report.app, ...parts].join("\n"))
    .digest("hex")
    .slice(0, 32);
}

export function getCulprit(report: Report): string | null {
  const frame = report.stack.find(({ own }) => own === true) ?? report.stack[0];
  return frame === undefined
    ? null
    : frame.function === undefined
      ? frame.file
      : `${frame.file} · ${frame.function}`;
}
