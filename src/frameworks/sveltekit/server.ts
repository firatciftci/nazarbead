import type { Tracker } from "../../node.ts";

type ServerEvent = {
  url: URL;
  request: Request;
  locals: object;
  getClientAddress: () => string;
};

type ServerFailure = {
  kind?: string;
  error: unknown;
  status?: number;
  event: { url: URL; locals: object };
};

export type ServerHandleOptions = {
  endpoint?: string;
  getUser?: (event: ServerEvent) => Promise<string | null | undefined>;
};

export function createErrorsHandle(
  getTracker: () => Tracker,
  { endpoint = "/__errors", getUser }: ServerHandleOptions = {},
) {
  return async <TEvent extends ServerEvent>({
    event,
    resolve,
  }: {
    event: TEvent;
    resolve: (event: TEvent) => Response | Promise<Response>;
  }): Promise<Response> =>
    event.url.pathname === endpoint
      ? getTracker().receive(event.request, {
          address: event.getClientAddress(),
          ...(getUser === undefined ? {} : { getUser: () => getUser(event) }),
        })
      : resolve(event);
}

export function createHandleError(
  getTracker: () => Tracker,
  {
    getUserId,
  }: { getUserId?: (locals: object) => string | null | undefined } = {},
) {
  return ({ kind = "unknown", error, event }: ServerFailure): void => {
    const status = (error as { status?: unknown } | null)?.status;
    const isExpected =
      kind === "framework" ||
      kind === "validation" ||
      (kind === "app" && typeof status === "number" && status < 500);
    if (isExpected) {
      return;
    }

    const user = getUserId?.(event.locals);
    if (kind === "unknown") {
      console.error(error);
    }

    getTracker().capture(error, {
      path: event.url.pathname,
      ...(user === null || user === undefined ? {} : { user }),
    });
  };
}
