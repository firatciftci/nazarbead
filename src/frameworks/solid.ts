import type { CaptureTarget } from "../browser.ts";

export function createErrorHook({ capture }: CaptureTarget) {
  return (error: unknown): void => {
    console.error(error);
    capture(error);
  };
}
