import type { CaptureTarget, ReporterOptions } from "../browser.ts";
import type { Report } from "../report.ts";
import { createReporter } from "../browser.ts";

const SAVED_KEY = "nazarbead";
const MAX_SAVED = 20;
const FATAL_WAIT = 2000;

type Handler = (error: unknown, isFatal?: boolean) => void;

type NativeGlobals = {
  ErrorUtils?: {
    getGlobalHandler: () => Handler;
    setGlobalHandler: (handler: Handler) => void;
  };
  HermesInternal?: {
    enablePromiseRejectionTracker?: (options: {
      allRejections: boolean;
      onUnhandled: (id: number, error: unknown) => void;
    }) => void;
  };
};

export type ReactNativeOptions = ReporterOptions & {
  endpoint: string;
  system?: string;
  storage?: {
    getItem: (key: string) => Promise<string | null>;
    setItem: (key: string, value: string) => Promise<unknown>;
  };
};

export function startReactNativeTracker({
  endpoint,
  storage,
  ...options
}: ReactNativeOptions): CaptureTarget {
  let saving: Promise<unknown> = Promise.resolve();

  async function post(report: Report): Promise<void> {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(report),
    });
    if (response.status >= 500 || response.status === 429) {
      throw new Error(`HTTP ${response.status}`);
    }
  }

  async function updateSaved(
    update: (saved: Array<Report>) => Array<Report>,
  ): Promise<unknown> {
    saving = saving
      .then(async () => {
        const saved = JSON.parse(
          (await storage?.getItem(SAVED_KEY)) ?? "[]",
        ) as Array<Report>;
        await storage?.setItem(
          SAVED_KEY,
          JSON.stringify(update(saved).slice(-MAX_SAVED)),
        );
      })
      .catch(() => {});
    return saving;
  }

  const { capture, flush } = createReporter({
    ...options,
    platform: "react-native",
    async send(report) {
      await updateSaved((saved) => [...saved, report]);
      await post(report);
      await updateSaved((saved) =>
        saved.filter(
          ({ at, type }) => at !== report.at || type !== report.type,
        ),
      );
    },
  });

  void updateSaved((saved) => {
    for (const report of saved) {
      void post(report).catch(async () =>
        updateSaved((current) => [...current, report]),
      );
    }

    return [];
  });

  const { ErrorUtils, HermesInternal } = globalThis as NativeGlobals;
  const previous = ErrorUtils?.getGlobalHandler();
  ErrorUtils?.setGlobalHandler((error, isFatal) => {
    capture(error);
    if (isFatal !== true) {
      previous?.(error, isFatal);
      return;
    }

    const timeout = new Promise((resolve) => setTimeout(resolve, FATAL_WAIT));
    void Promise.race([flush(), timeout]).finally(() =>
      previous?.(error, isFatal),
    );
  });
  HermesInternal?.enablePromiseRejectionTracker?.({
    allRejections: true,
    onUnhandled: (_, error) => {
      console.warn("Unhandled promise rejection:", error);
      capture(error);
    },
  });

  return { capture };
}
