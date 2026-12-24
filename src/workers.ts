import type { Report } from "./report.ts";
import { cleanReport } from "./clean.ts";
import { describeError } from "./stack.ts";

type Context = { waitUntil: (promise: Promise<unknown>) => void };
type Entry = (input: never, env: never, context: never) => unknown;

export type WorkerOptions<TEnvironment> = {
  app: string;
  endpoint: string;
  getVersion: (env: TEnvironment) => string;
};

const HANDLERS = ["fetch", "scheduled", "queue", "email"] as const;

export function withErrors<TEnvironment, THandler extends object>(
  handler: THandler,
  { app, endpoint, getVersion }: WorkerOptions<TEnvironment>,
): THandler {
  const wrapped = { ...handler } as Record<string, unknown>;
  for (const name of HANDLERS) {
    const entry = (handler as Record<string, unknown>)[name] as
      | Entry
      | undefined;
    if (entry === undefined) {
      continue;
    }

    wrapped[name] = async (
      input: { url?: string },
      env: TEnvironment,
      context: Context,
    ) => {
      try {
        return await entry.call(
          handler,
          input as never,
          env as never,
          context as never,
        );
      } catch (error) {
        const described = describeError(error);
        const report: Report = cleanReport({
          format: 1,
          app,
          platform: "worker",
          version: getVersion(env),
          ...described,
          stack: described.stack.map((frame) => ({
            ...frame,
            own: !frame.file.includes("node_modules/"),
          })),
          at: new Date().toISOString(),
          count: 1,
          path:
            name === "fetch" && input.url !== undefined
              ? new URL(input.url).pathname
              : name,
          system: "Cloudflare Workers",
        });
        context.waitUntil(
          fetch(endpoint, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(report),
          }).catch(() => {}),
        );
        throw error;
      }
    };
  }

  return wrapped as THandler;
}
