import type { Tracker } from "./node.ts";
import type { Cause, Frame, Platform, Report } from "./report.ts";
import { LIMITS } from "./report.ts";

type Fields = Record<string, unknown>;

const MAX_BODY = 1_048_576;
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers":
    "content-type, content-encoding, x-sentry-auth",
};

function fields(value: unknown): Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : {};
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function list(value: unknown): Array<Fields> {
  const values = Array.isArray(value) ? value : fields(value)["values"];
  return Array.isArray(values) ? values.map(fields) : [];
}

function readFrame(frame: Fields): Frame {
  const name = text(frame["function"]);
  const line = frame["lineno"];
  const column = frame["colno"];
  return {
    file:
      text(frame["filename"]) ??
      text(frame["module"]) ??
      text(frame["package"]) ??
      "unknown",
    ...(name === undefined || name === "?" ? {} : { function: name }),
    ...(typeof line === "number" ? { line } : {}),
    ...(typeof column === "number" ? { column } : {}),
    own: frame["in_app"] === true,
  };
}

function readException(exception: Fields): Cause {
  const frames = fields(exception["stacktrace"])["frames"];
  return {
    type: text(exception["type"]) ?? "Error",
    message: text(exception["value"]) ?? "",
    stack: Array.isArray(frames)
      ? frames.slice(-LIMITS.frames).toReversed().map(fields).map(readFrame)
      : [],
  };
}

function getPlatform(event: Fields): Platform {
  const sdk = text(fields(event["sdk"])["name"]) ?? "";
  return /browser|react(?!-native)|vue|svelte|solid|angular/u.test(sdk) &&
    event["platform"] === "javascript"
    ? "browser"
    : "other";
}

function getSystem(event: Fields): string | undefined {
  const contexts = fields(event["contexts"]);
  const parts = ["browser", "os", "runtime", "device"].flatMap((key) => {
    const context = fields(contexts[key]);
    const name = text(context["name"]) ?? text(context["model"]);
    return name === undefined
      ? []
      : [[name, text(context["version"])].filter(Boolean).join(" ")];
  });
  return parts.length === 0 ? undefined : parts.join(", ");
}

export function translateSentryEvent(
  event: Fields,
  app: string,
): Report | null {
  const exceptions = list(event["exception"]).map(readException).toReversed();
  const [main, ...causes] = exceptions;
  const message =
    text(event["message"]) ?? text(fields(event["logentry"])["formatted"]);
  if (main === undefined && message === undefined) {
    return null;
  }

  const url = text(fields(event["request"])["url"]);
  const path =
    url !== undefined && URL.canParse(url)
      ? new URL(url).pathname
      : text(event["transaction"]);
  const system = getSystem(event);
  const at = event["timestamp"];
  return {
    format: 1,
    app,
    platform: getPlatform(event),
    version: text(event["release"])?.slice(0, 64) ?? "unknown",
    ...(main ?? { type: "Message", message: message ?? "", stack: [] }),
    at: new Date(
      typeof at === "number" ? at * 1000 : (text(at) ?? Date.now()),
    ).toISOString(),
    count: 1,
    ...(causes.length === 0 ? {} : { causes: causes.slice(0, LIMITS.causes) }),
    ...(path === undefined ? {} : { path }),
    ...(system === undefined ? {} : { system }),
  };
}

export function readSentryEnvelope(body: string): Array<Fields> {
  const lines = body.split("\n");
  const events: Array<Fields> = [];
  for (let index = 1; index + 1 < lines.length; index += 2) {
    const header = lines[index];
    if (header === undefined || header === "") {
      index -= 1;
      continue;
    }

    if (fields(JSON.parse(header))["type"] === "event") {
      events.push(fields(JSON.parse(lines[index + 1] ?? "{}")));
    }
  }

  return events;
}

async function readBody(request: Request): Promise<string> {
  const encoding = request.headers.get("content-encoding");
  const stream =
    encoding === "gzip" || encoding === "deflate"
      ? request.body?.pipeThrough(
          new DecompressionStream(encoding) as ReadableWritablePair<
            Uint8Array,
            Uint8Array
          >,
        )
      : request.body;
  const decoder = new TextDecoder();
  let body = "";
  let size = 0;
  for await (const chunk of (stream ??
    []) as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > MAX_BODY) {
      throw new Error("Too large");
    }

    body += decoder.decode(chunk, { stream: true });
  }

  return body;
}

export type SentryOptions = {
  projects: Record<string, string>;
  getAddress?: (request: Request) => string | undefined;
};

export function createSentryMiddleware(
  tracker: Tracker,
  { projects, getAddress }: SentryOptions,
) {
  return async (
    request: Request,
    next: () => Response | Promise<Response>,
  ): Promise<Response> => {
    const { pathname } = new URL(request.url);
    const [, project, kind] =
      /^\/api\/(\w+)\/(envelope|store)\/?$/u.exec(pathname) ?? [];
    const app = project === undefined ? undefined : projects[project];
    if (app === undefined) {
      return next();
    }

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS });
    }

    try {
      const body = await readBody(request);
      const events =
        kind === "store"
          ? [fields(JSON.parse(body))]
          : readSentryEnvelope(body);
      const address = getAddress?.(request);
      let status = 200;
      for (const event of events) {
        const report = translateSentryEvent(event, app);
        if (report === null) {
          continue;
        }

        while (
          JSON.stringify(report).length > LIMITS.body &&
          report.stack.length > 0
        ) {
          report.stack = report.stack.slice(0, report.stack.length >> 1);
          delete report.causes;
        }

        const user = fields(event["user"])["id"];
        const response = await tracker.receive(
          new Request(request.url, {
            method: "POST",
            body: JSON.stringify(report),
            headers: { "user-agent": request.headers.get("user-agent") ?? "" },
          }),
          {
            ...(address === undefined ? {} : { address }),
            getUser: async () =>
              typeof user === "string" || typeof user === "number"
                ? String(user)
                : null,
          },
        );
        status = response.status === 204 ? status : response.status;
      }

      return Response.json({}, { status, headers: CORS });
    } catch {
      return Response.json({}, { status: 400, headers: CORS });
    }
  };
}
