import { Worker } from "node:worker_threads";
import type {
  SymbolKey,
  Translated,
  TranslateRequest,
  WorkerRequest,
  WorkerResponse,
} from "./translate-worker.ts";
import { WORKER_SOURCE } from "./translate-worker.generated.ts";

const IDLE = 60_000;
const TIMEOUT = 10_000;

export type Translator = {
  translate: (request: Omit<TranslateRequest, "id">) => Promise<Translated>;
  close: () => Promise<void>;
};

export function createTranslator(
  loadSymbols: (key: SymbolKey) => Promise<Uint8Array | null>,
): Translator {
  const waiting = new Map<number, (translated: Translated | null) => void>();
  let worker: Worker | null = null;
  let idle: NodeJS.Timeout | undefined;
  let nextId = 0;

  async function close(): Promise<void> {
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
      resourceLimits: { maxOldGenerationSizeMb: 512 },
    });
    started.unref();
    started.on("message", (response: WorkerResponse) => {
      if ("id" in response) {
        waiting.get(response.id)?.({
          type: response.type,
          stack: response.stack,
        });
        return;
      }

      void loadSymbols(response.key)
        .catch(() => null)
        .then((data) =>
          started.postMessage({
            loaded: response.load,
            data,
          } satisfies WorkerRequest),
        );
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
      const untranslated = { type: request.type, stack: request.stack };
      if (request.stack.length === 0) {
        return untranslated;
      }

      clearTimeout(idle);
      worker ??= start();
      const id = nextId++;
      const { promise, resolve } = Promise.withResolvers<Translated | null>();
      const timeout = setTimeout(resolve, TIMEOUT, null);
      waiting.set(id, resolve);
      worker.postMessage({ ...request, id } satisfies TranslateRequest);
      const translated = await promise;
      clearTimeout(timeout);
      waiting.delete(id);
      if (waiting.size === 0) {
        clearTimeout(idle);
        idle = setTimeout(() => void close(), IDLE);
        idle.unref();
      }

      return translated ?? untranslated;
    },
    close,
  };
}
