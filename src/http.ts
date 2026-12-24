import type { IncomingMessage, ServerResponse } from "node:http";
import type { Tracker } from "./node.ts";
import { Readable } from "node:stream";

export type ReceiveOptions = {
  endpoint?: string;
  getAddress?: (request: Request) => string | undefined;
  getUser?: (request: Request) => Promise<string | null | undefined>;
};

export function createMiddleware(
  tracker: Tracker,
  { endpoint = "/__errors", getAddress, getUser }: ReceiveOptions = {},
) {
  return async (
    request: Request,
    next: () => Response | Promise<Response>,
  ): Promise<Response> => {
    if (new URL(request.url).pathname !== endpoint) {
      return next();
    }

    const address = getAddress?.(request);
    return tracker.receive(request, {
      ...(address === undefined ? {} : { address }),
      ...(getUser === undefined ? {} : { getUser: () => getUser(request) }),
    });
  };
}

export function createNodeMiddleware(
  tracker: Tracker,
  options: ReceiveOptions = {},
) {
  const endpoint = options.endpoint ?? "/__errors";
  return (
    incoming: IncomingMessage,
    outgoing: ServerResponse,
    next: () => void,
  ): void => {
    if (incoming.url?.split("?", 1)[0] !== endpoint) {
      next();
      return;
    }

    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (typeof value === "string") {
        headers.set(name, value);
      }
    }

    const method = incoming.method ?? "GET";
    const request = new Request(new URL(endpoint, "http://localhost"), {
      method,
      headers,
      ...(method === "POST"
        ? {
            body: Readable.toWeb(incoming) as ReadableStream<Uint8Array>,
            duplex: "half",
          }
        : {}),
    } as RequestInit);
    const address =
      options.getAddress?.(request) ?? incoming.socket.remoteAddress;
    void tracker
      .receive(request, {
        ...(address === undefined ? {} : { address }),
        ...(options.getUser === undefined
          ? {}
          : { getUser: async () => options.getUser?.(request) }),
      })
      .then(({ status }) => {
        outgoing.writeHead(status).end();
      })
      .catch(() => outgoing.writeHead(500).end());
  };
}
