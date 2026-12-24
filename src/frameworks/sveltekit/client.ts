import type { BrowserOptions, BrowserTracker } from "../../browser.ts";
import { startBrowserTracker } from "../../browser.ts";

export type { BrowserOptions, BrowserTracker } from "../../browser.ts";

export function trackErrors(options: BrowserOptions): {
  tracker: BrowserTracker;
  handleError: (failure: { kind?: string; error: unknown }) => void;
} {
  const tracker = startBrowserTracker(options);
  return {
    tracker,
    handleError({ kind = "unknown", error }) {
      if (kind !== "unknown") {
        return;
      }

      console.error(error);
      tracker.capture(error);
    },
  };
}
