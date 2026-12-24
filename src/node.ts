import { createHmac } from "node:crypto";
import { release, type } from "node:os";
import process from "node:process";
import type { Cause, Platform, Report } from "./report.ts";
import type {
  Batch,
  SavedIssue,
  Storage,
  StoredReport,
  SymbolFormat,
} from "./storage.ts";
import { cleanReport } from "./clean.ts";
import { getCulprit, getFingerprint, normalizeMessage } from "./group.ts";
import { LIMITS, readReport } from "./report.ts";
import { describeError } from "./stack.ts";
import { createTranslator } from "./translate.ts";

export { createMiddleware, createNodeMiddleware } from "./http.ts";
export type { ReceiveOptions } from "./http.ts";

const FLUSH_DELAY = 2000;
const MAX_WAITING = 1000;
const PER_MINUTE = 60;
const MAX_ADDRESSES = 10_000;
const MAINTENANCE = 3_600_000;
const EXAMPLES_PER_BATCH = 5;
const SYMBOL_FORMATS: Partial<Record<Platform, SymbolFormat>> = {
  ios: "apple",
  android: "r8",
  "react-native": "source-map",
};

type Waiting = {
  report: Report;
  visitor?: string;
  user?: string;
  isOwnVersion: boolean;
};

export type TrackerOptions = {
  app: string;
  version: string;
  storage: Storage;
  secret: string;
  mapsDirectory?: string;
  acceptedApps?: Array<string>;
  onSaved?: (issues: Array<SavedIssue>) => Promise<void> | void;
};

export type CaptureDetails = { path?: string; user?: string; group?: string };

export type Tracker = {
  capture: (error: unknown, details?: CaptureDetails) => void;
  receive: (
    request: Request,
    context?: {
      address?: string;
      getUser?: () => Promise<string | null | undefined>;
    },
  ) => Promise<Response>;
  flush: () => Promise<void>;
  close: () => Promise<void>;
  exitOnCrash: () => void;
};

function logLost(error: unknown, waiting: Array<Waiting>): void {
  const { type: name, message } = describeError(error);
  const reports = new Map<string, number>();
  for (const { report } of waiting) {
    const summary = `${report.app} ${report.type}: ${normalizeMessage(report.message)} (${getCulprit(report) ?? "unknown place"})`;
    reports.set(summary, (reports.get(summary) ?? 0) + report.count);
  }

  console.error(
    JSON.stringify({
      source: "nazarbead",
      problem: `${name}: ${message}`,
      lost: waiting.length,
      reports: Object.fromEntries([...reports].slice(0, 10)),
    }),
  );
}

async function readBody(request: Request): Promise<string | null> {
  if (
    Number(request.headers.get("content-length") ?? 0) > LIMITS.body ||
    request.body === null
  ) {
    return null;
  }

  const decoder = new TextDecoder();
  let body = "";
  let size = 0;
  for await (const chunk of request.body as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > LIMITS.body) {
      return null;
    }

    body += decoder.decode(chunk, { stream: true });
  }

  return body;
}

function shrink(report: StoredReport): StoredReport {
  if (JSON.stringify(report).length <= LIMITS.example) {
    return report;
  }

  const { causes: _, ...rest } = report;
  return { ...rest, stack: report.stack.slice(0, 20) };
}

function createIssue(
  report: Report,
  fingerprint: string,
  isOutdated: boolean,
): Batch["issues"][number] {
  return {
    app: report.app,
    fingerprint,
    platform: report.platform,
    type: report.type,
    message: report.message,
    normalizedMessage: normalizeMessage(report.message),
    culprit: getCulprit(report),
    version: report.version,
    isOutdated,
    count: 0,
    firstAt: report.at,
    lastAt: report.at,
    visitors: [],
    examples: [],
  };
}

export function createTracker({
  app,
  version,
  storage,
  secret,
  mapsDirectory,
  acceptedApps = [],
  onSaved,
}: TrackerOptions): Tracker {
  const apps = new Set([app, ...acceptedApps]);
  const translator = createTranslator(
    async ({ app: owner, format, build }) =>
      (await storage.loadSymbols?.(owner, format, build)) ?? null,
  );
  const seen = new WeakSet<object>();
  const dropped = new Map<string, number>();
  const system = `${type()} ${release()}, Node.js ${process.versions.node}`;
  let waiting: Array<Waiting> = [];
  let addresses = new Map<string, number>();
  let minute = 0;
  let timer: NodeJS.Timeout | undefined;
  let saving: Promise<void> | null = null;
  let maintainedAt = 0;
  let isRegistered = false;

  function drop(reason: string): void {
    dropped.set(reason, (dropped.get(reason) ?? 0) + 1);
    schedule();
  }

  function schedule(): void {
    timer ??= setTimeout(() => void flush(), FLUSH_DELAY);
    timer.unref();
  }

  function add(entry: Waiting): void {
    if (waiting.length >= MAX_WAITING) {
      drop("queue full");
      return;
    }

    waiting.push(entry);
    schedule();
  }

  async function translate(entry: Waiting): Promise<Waiting> {
    const { report, isOwnVersion } = entry;
    const format = SYMBOL_FORMATS[report.platform];
    if (!isOwnVersion && format === undefined) {
      return entry;
    }

    const options = {
      isBrowser: report.platform === "browser",
      mapsDirectory: mapsDirectory ?? null,
      symbols:
        format === undefined
          ? null
          : { app: report.app, version: report.version, format },
    };
    const [error, causes] = await Promise.all([
      translator.translate({
        ...options,
        type: report.type,
        stack: report.stack,
      }),
      Promise.all(
        (report.causes ?? []).map(async (cause): Promise<Cause> => ({
          ...cause,
          ...(await translator.translate({
            ...options,
            type: cause.type,
            stack: cause.stack,
          })),
        })),
      ),
    ]);
    return {
      ...entry,
      report: { ...report, ...error, ...(causes.length > 0 && { causes }) },
    };
  }

  function addVisitor(
    { fingerprint, visitors }: Batch["issues"][number],
    visitor: string | undefined,
  ): void {
    if (visitor === undefined || visitors.length >= 1000) {
      return;
    }

    const hash = createHmac("sha256", secret)
      .update(`${fingerprint}\n${visitor}`)
      .digest("base64url")
      .slice(0, 22);
    if (!visitors.includes(hash)) {
      visitors.push(hash);
    }
  }

  function group(entries: Array<Waiting>): Batch["issues"] {
    const issues = new Map<string, Batch["issues"][number]>();
    for (const { report, user, visitor, isOwnVersion } of entries) {
      const isOutdated =
        report.platform === "browser" && report.app === app && !isOwnVersion;
      const fingerprint = getFingerprint(report);
      const key = `${fingerprint} ${isOutdated} ${report.version}`;
      let issue = issues.get(key);
      if (issue === undefined) {
        issue = createIssue(report, fingerprint, isOutdated);
        issues.set(key, issue);
      }

      issue.count += report.count;
      issue.firstAt = report.at < issue.firstAt ? report.at : issue.firstAt;
      issue.lastAt = report.at > issue.lastAt ? report.at : issue.lastAt;
      addVisitor(issue, visitor);
      if (issue.examples.length < EXAMPLES_PER_BATCH) {
        issue.examples.push(
          shrink({
            ...report,
            ...(user !== undefined && { user }),
            ...(isOutdated && { outdated: true }),
          }),
        );
      }
    }

    return [...issues.values()];
  }

  async function save(): Promise<void> {
    const entries = waiting;
    const losses = [...dropped];
    waiting = [];
    dropped.clear();
    try {
      if (!isRegistered) {
        await storage.registerVersion(app, version);
        isRegistered = true;
      }

      if (entries.length > 0 || losses.length > 0) {
        const translated = await Promise.all(
          entries.map(async (entry) => translate(entry)),
        );
        const saved = await storage.save({
          issues: group(translated),
          dropped: losses.map(([reason, count]) => ({ app, reason, count })),
        });
        await onSaved?.(saved);
      }

      if (Date.now() - maintainedAt > MAINTENANCE) {
        maintainedAt = Date.now();
        await storage.maintain();
      }
    } catch (error) {
      if (entries.length > 0) {
        logLost(error, entries);
      }

      for (const [reason, count] of losses) {
        dropped.set(reason, (dropped.get(reason) ?? 0) + count);
      }

      if (entries.length > 0) {
        dropped.set(
          "not saved",
          (dropped.get("not saved") ?? 0) + entries.length,
        );
      }
    }
  }

  async function flush(): Promise<void> {
    clearTimeout(timer);
    timer = undefined;
    while (saving !== null) {
      await saving;
    }

    saving = save();
    await saving;
    saving = null;
    if (waiting.length > 0) {
      schedule();
    }
  }

  function capture(error: unknown, details: CaptureDetails = {}): void {
    try {
      if (typeof error === "object" && error !== null) {
        if (seen.has(error)) {
          return;
        }

        seen.add(error);
      }

      const { user, ...rest } = details;
      add({
        report: cleanReport({
          format: 1,
          app,
          platform: "node",
          version,
          ...describeError(error),
          at: new Date().toISOString(),
          count: 1,
          system,
          ...rest,
        }),
        isOwnVersion: true,
        ...(user !== undefined && { user }),
      });
    } catch (error_) {
      logLost(error_, []);
    }
  }

  function isAllowed(address: string): boolean {
    const now = Math.floor(Date.now() / 60_000);
    if (now !== minute || addresses.size > MAX_ADDRESSES) {
      minute = now;
      addresses = new Map();
    }

    const count = (addresses.get(address) ?? 0) + 1;
    addresses.set(address, count);
    return count <= PER_MINUTE;
  }

  schedule();

  return {
    capture,
    flush,
    async receive(request, { address, getUser } = {}) {
      if (request.method !== "POST") {
        return new Response(null, { status: 405, headers: { allow: "POST" } });
      }

      if (!isAllowed(address ?? "")) {
        drop("too many from one address");
        return new Response(null, { status: 429 });
      }

      if (waiting.length >= MAX_WAITING) {
        drop("queue full");
        return new Response(null, { status: 503 });
      }

      const accepted = await readBody(request)
        .then((body) => (body === null ? null : readReport(JSON.parse(body))))
        .catch(() => null);
      if (
        accepted === null ||
        accepted.platform === "node" ||
        !apps.has(accepted.app)
      ) {
        drop("not a valid report");
        return new Response(null, { status: 400 });
      }

      const agent = request.headers.get("user-agent")?.slice(0, LIMITS.text);
      const user = await getUser?.().catch(() => null);
      add({
        report: cleanReport({
          ...accepted,
          ...(accepted.system === undefined &&
            agent !== undefined && { system: agent }),
        }),
        isOwnVersion: accepted.app === app && accepted.version === version,
        ...(user != null && { user }),
        ...(address !== undefined && { visitor: address }),
      });
      return new Response(null, { status: 204 });
    },
    async close() {
      await flush();
      clearTimeout(timer);
      await translator.close();
    },
    exitOnCrash() {
      process.on("uncaughtException", (error) => {
        console.error(error);
        process.exitCode = 1;
        capture(error);
        setTimeout(() => process.exit(1), 2000);
        void flush().finally(() => process.exit(1));
      });
    },
  };
}
