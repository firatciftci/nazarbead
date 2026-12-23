import type { Frame } from "./report.ts";
import type { TranslateRequest } from "./translate-worker.ts";
import { Worker } from "node:worker_threads";
import { WORKER_SOURCE } from "./translate-worker.generated.ts";

const IDLE = 60_000;
const TIMEOUT = 10_000;

export type Translator = {
  translate: (request: Omit<TranslateRequest, "id">) => Promise<Array<Frame>>;
  close: () => Promise<void>;
};

export function createTranslator(): Translator {
  const waiting = new Map<number, (stack: Array<Frame> | null) => void>();
  let worker: Worker | null = null;
  let idle: NodeJS.Timeout | undefined;
  let nextId = 0;

  async function close() {
    clearTimeout(idle);
    const closing = worker;
    worker = null;
    for (const finish of waiting.values()) {
      finish(null);
    }

    waiting.clear();
    await closing?.terminate();
  }

  function start(): Worker {
    const started = new Worker(WORKER_SOURCE, {
      eval: true,
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    started.unref();
    started.on("message", ({ id, stack }: { id: number; stack: Array<Frame> }) => {
      waiting.get(id)?.(stack);
    });
    started.on("error", () => {
      if (worker === started) {
        void close();
      }
    });
    return started;
  }

  return {
    async translate(request) {
      if (request.stack.length === 0) {
        return request.stack;
      }

      clearTimeout(idle);
      worker ??= start();
      const id = nextId++;
      const { promise, resolve } = Promise.withResolvers<Array<Frame> | null>();
      const timeout = setTimeout(resolve, TIMEOUT, null);
      waiting.set(id, resolve);
      worker.postMessage({ ...request, id } satisfies TranslateRequest);
      const stack = await promise;
      clearTimeout(timeout);
      waiting.delete(id);
      if (waiting.size === 0) {
        clearTimeout(idle);
        idle = setTimeout(() => void close(), IDLE);
        idle.unref();
      }

      return stack ?? request.stack;
    },
    close,
  };
}
