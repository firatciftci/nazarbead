import type { ReceiveOptions } from "../http.ts";
import type { Tracker } from "../node.ts";

function record(tracker: Tracker, error: unknown, path?: string): void {
  if (
    error instanceof Response ||
    (typeof error === "object" && error !== null && "isNotFound" in error)
  ) {
    return;
  }

  tracker.capture(error, path === undefined ? {} : { path });
}

/** Receives reports from browsers and records errors in server routes. */
export function createRequestMiddleware(
  tracker: Tracker,
  { endpoint = "/__errors", getAddress, getUser }: ReceiveOptions = {},
) {
  return async <TResult>({
    request,
    next,
  }: {
    request: Request;
    next: () => TResult | Promise<TResult>;
  }): Promise<TResult | Response> => {
    const { pathname } = new URL(request.url);
    if (pathname === endpoint) {
      const address = getAddress?.(request);
      return tracker.receive(request, {
        ...(address !== undefined && { address }),
        ...(getUser !== undefined && { getUser: async () => getUser(request) }),
      });
    }

    try {
      return await next();
    } catch (error) {
      record(tracker, error, pathname);
      throw error;
    }
  };
}

/** Records errors in server functions. */
export function createFunctionMiddleware(tracker: Tracker) {
  return async <TResult>({
    next,
  }: {
    next: () => TResult | Promise<TResult>;
  }): Promise<TResult> => {
    try {
      return await next();
    } catch (error) {
      record(tracker, error);
      throw error;
    }
  };
}

type Loaded = {
  request: Request;
  router: { state: { matches: ReadonlyArray<{ error?: unknown }> } };
};

/** Records errors in loaders, which TanStack Router catches before any middleware can see them. */
export function captureLoaderErrors<TContext extends Loaded, TResult>(
  tracker: Tracker,
  render: (context: TContext) => TResult,
): (context: TContext) => TResult {
  return (context) => {
    for (const { error } of context.router.state.matches) {
      if (error !== undefined && error !== null) {
        record(tracker, error, new URL(context.request.url).pathname);
      }
    }

    return render(context);
  };
}

/** Marks errors that the server sends to the browser, so that the browser doesn't report them again. */
export const serverErrors: {
  key: "nazarbead";
  test: (value: unknown) => value is Error;
  toSerializable: (error: Error) => { message: string };
  fromSerializable: (error: { message: string }) => Error;
} = {
  key: "nazarbead",
  test: (value) => value instanceof Error,
  toSerializable: ({ message }) => ({ message }),
  fromSerializable: ({ message }) =>
    Object.assign(new Error(message), { digest: "nazarbead" }),
};
