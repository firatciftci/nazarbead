import type { Platform, Report } from "./report.ts";
import { cleanPath } from "./clean.ts";
import { describeError } from "./stack.ts";

const MAX_REPORTS = 10;
const SEND_DELAY = 1000;

const NOISE =
  /^(?:Script error\.?|ResizeObserver loop.*|Failed to fetch.*|Load failed.*|NetworkError when attempting.*|The (?:operation was aborted|network connection was lost|Internet connection appears to be offline).*|(?:signal is aborted|The user aborted a request).*|cancell?ed|navigation (?:was )?aborted|Transition was (?:skipped|aborted because of invalid state).*|Skipping view transition because.*|.*\b__(?:gCrWeb|firefox__)\b.*|Importing a module script failed.*|error loading dynamically imported module.*|Unable to preload CSS.*|Non-Error promise rejection captured.*)$/iu;
const EXTENSION =
  /^(?:chrome|moz|safari|safari-web|webkit-masked|ms-browser)-?(?:extension|url):/iu;

export type CaptureTarget = {
  capture: (
    error: unknown,
    details?: { group?: string; path?: string },
  ) => void;
};

export type ReporterOptions = {
  app: string;
  version: string;
  ignore?: Array<RegExp>;
};

export type Reporter = CaptureTarget & { flush: () => Promise<void> };

export function createReporter({
  app,
  version,
  ignore = [],
  platform,
  system,
  getPath,
  send,
}: ReporterOptions & {
  platform: Platform;
  system?: string;
  getPath?: () => string | undefined;
  send: (report: Report) => Promise<void>;
}): Reporter {
  const seen = new WeakSet<object>();
  const waiting = new Map<string, Report>();
  const sent = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function flush(): Promise<void> {
    clearTimeout(timer);
    timer = undefined;
    const reports = [...waiting.values()];
    waiting.clear();
    await Promise.all(
      reports.map(async (report) => send(report).catch(() => {})),
    );
  }

  return {
    flush,
    capture(error, details = {}) {
      try {
        if (typeof error === "object" && error !== null) {
          const { name, digest } = error as {
            name?: unknown;
            digest?: unknown;
          };
          if (
            name === "AbortError" ||
            typeof digest === "string" ||
            seen.has(error)
          ) {
            return;
          }

          seen.add(error);
        }

        const described = describeError(error);
        if (
          NOISE.test(described.message) ||
          ignore.some((pattern) => pattern.test(described.message)) ||
          described.stack.some(({ file }) => EXTENSION.test(file))
        ) {
          return;
        }

        const top = described.stack[0];
        const key = `${described.type}|${described.message}|${top?.file}:${top?.line}:${top?.column}`;
        const repeat = waiting.get(key);
        if (repeat !== undefined) {
          repeat.count += 1;
          return;
        }

        const isRepeat = sent.has(key);
        if (!isRepeat && sent.size >= MAX_REPORTS) {
          return;
        }

        sent.add(key);
        const path = details.path ?? getPath?.();
        waiting.set(key, {
          format: 1,
          app,
          platform,
          version,
          ...described,
          at: new Date().toISOString(),
          count: 1,
          ...(system !== undefined && { system }),
          ...(path !== undefined && { path: cleanPath(path) }),
          ...(details.group !== undefined && { group: details.group }),
        });
        timer ??= setTimeout(
          () => void flush(),
          isRepeat ? SEND_DELAY * 30 : SEND_DELAY,
        );
      } catch {}
    },
  };
}

export type BrowserOptions = ReporterOptions & { endpoint?: string };

export type BrowserTracker = CaptureTarget & { stop: () => void };

export function startBrowserTracker({
  endpoint = "/__errors",
  ...options
}: BrowserOptions): BrowserTracker {
  const { capture, flush } = createReporter({
    ...options,
    platform: "browser",
    getPath: () => location.pathname,
    async send(report) {
      await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(report),
        keepalive: true,
      });
    },
  });
  const listeners = new AbortController();
  const { signal } = listeners;
  addEventListener("error", (event) => capture(event.error ?? event.message), {
    signal,
  });
  addEventListener("unhandledrejection", (event) => capture(event.reason), {
    signal,
  });
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState === "hidden") {
        void flush();
      }
    },
    { signal },
  );

  return {
    capture,
    stop() {
      void flush();
      listeners.abort();
    },
  };
}
