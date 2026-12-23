import type { Report } from "./report.ts";
import { cleanPath } from "./clean.ts";
import { describeError } from "./stack.ts";

const MAX_REPORTS = 10;
const SEND_DELAY = 1000;

const NOISE =
  /^(?:Script error\.?|ResizeObserver loop.*|Failed to fetch.*|Load failed.*|NetworkError when attempting.*|The (?:operation was aborted|network connection was lost|Internet connection appears to be offline).*|(?:signal is aborted|The user aborted a request).*|cancell?ed|Importing a module script failed.*|error loading dynamically imported module.*|Unable to preload CSS.*|Non-Error promise rejection captured.*)$/iu;
const EXTENSION = /^(?:chrome|moz|safari|safari-web|webkit-masked|ms-browser)-?(?:extension|url):/iu;

export type BrowserOptions = {
  app: string;
  version: string;
  endpoint?: string;
  ignore?: Array<RegExp>;
};

export type BrowserTracker = {
  capture: (error: unknown, details?: { group?: string }) => void;
  stop: () => void;
};

export function startBrowserTracker({
  app,
  version,
  endpoint = "/__errors",
  ignore = [],
}: BrowserOptions): BrowserTracker {
  const seen = new WeakSet<object>();
  const waiting = new Map<string, Report>();
  const sent = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  function send() {
    clearTimeout(timer);
    timer = undefined;
    if (waiting.size === 0) {
      return;
    }

    const reports = [...waiting.values()];
    waiting.clear();
    for (const report of reports) {
      void fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(report),
        keepalive: true,
      }).catch(() => {});
    }
  }

  function capture(error: unknown, details: { group?: string } = {}) {
    try {
      if (typeof error === "object" && error !== null) {
        if (seen.has(error)) {
          return;
        }

        seen.add(error);
        if ((error as Error).name === "AbortError") {
          return;
        }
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

      if (!sent.has(key) && sent.size >= MAX_REPORTS) {
        return;
      }

      const delay = sent.has(key) ? SEND_DELAY * 30 : SEND_DELAY;
      sent.add(key);
      waiting.set(key, {
        format: 1,
        app,
        platform: "browser",
        version,
        ...described,
        at: new Date().toISOString(),
        count: 1,
        path: cleanPath(location.pathname),
        ...details,
      });
      timer ??= setTimeout(send, delay);
    } catch {
      return;
    }
  }

  function onError(event: ErrorEvent) {
    capture(event.error ?? event.message);
  }

  function onRejection(event: PromiseRejectionEvent) {
    capture(event.reason);
  }

  function onHide() {
    if (document.visibilityState === "hidden") {
      send();
    }
  }

  addEventListener("error", onError);
  addEventListener("unhandledrejection", onRejection);
  document.addEventListener("visibilitychange", onHide);

  return {
    capture,
    stop() {
      send();
      removeEventListener("error", onError);
      removeEventListener("unhandledrejection", onRejection);
      document.removeEventListener("visibilitychange", onHide);
    },
  };
}
