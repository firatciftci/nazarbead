import type { CaptureTarget } from "../browser.ts";

export function createBoundaryHandler({ capture }: CaptureTarget) {
  return (error: unknown): void => {
    console.error(error);
    capture(error);
  };
}
