import type { App } from "vue";
import type { CaptureTarget } from "../browser.ts";

export function createErrorsPlugin({ capture }: CaptureTarget): {
  install(app: App): void;
} {
  return {
    install(app: App) {
      const previous = app.config.errorHandler;
      app.config.errorHandler = (error, instance, info) => {
        capture(error);
        if (previous === undefined) {
          console.error(error);
        } else {
          previous(error, instance, info);
        }
      };
    },
  };
}
