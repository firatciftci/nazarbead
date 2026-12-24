import type { Report } from "./report.ts";

const RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\n\s*params: [\s\S]*$/u, ""],
  [/\b([a-z][a-z\d+.-]*:\/\/)[^\s/@]+@/giu, "$1"],
  [/(\b[a-z][a-z\d+.-]*:\/\/[^\s?#"'<>()]*)[?#][^\s"'<>()]*/giu, "$1"],
  [
    /[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63})+/gu,
    "<email>",
  ],
  [/\b(bearer|basic)\s+[\w.~+/=-]{8,}/giu, "$1 <secret>"],
  [
    /\b(password|passwd|secret|token|api[_-]?key|authorization|cookie)(["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/giu,
    "$1$2<secret>",
  ],
  [/\beyJ[\w-]+\.[\w-]+(?:\.[\w-]*)?/gu, "<secret>"],
  [/\b(?:sk|pk|rk|re|whsec|ghp|gho|npm)_\w{8,}/gu, "<secret>"],
  [/\b(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{40,}/giu, "<secret>"],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/gu, "<address>"],
  [/(?<![\w:])(?:[\da-f]{1,4}:){4,7}[\da-f:]*[\da-f]/giu, "<address>"],
];

export function cleanText(text: string): string {
  let cleaned = text;
  for (const [pattern, replacement] of RULES) {
    cleaned = cleaned.replace(pattern, replacement);
  }

  return cleaned;
}

export function cleanPath(path: string): string {
  return cleanText(path.replace(/[?#].*$/su, ""));
}

export function cleanReport(report: Report): Report {
  return {
    ...report,
    message: cleanText(report.message),
    ...(report.path === undefined ? {} : { path: cleanPath(report.path) }),
    ...(report.causes === undefined
      ? {}
      : {
          causes: report.causes.map((cause) => ({
            ...cause,
            message: cleanText(cause.message),
          })),
        }),
  };
}
