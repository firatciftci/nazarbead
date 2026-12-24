import type { ReceiveOptions } from "../../http.ts";
import type { Tracker } from "../../node.ts";

export type NextOptions = {
  /** Keeps a serverless function alive until its errors are saved, such as `waitUntil` from `@vercel/functions`. */
  waitUntil?: (saving: Promise<void>) => void;
};

export function createRequestErrorHandler(
  tracker: Tracker,
  { waitUntil }: NextOptions = {},
) {
  return (error: unknown, { path }: { path: string }): void => {
    tracker.capture(error, { path });
    waitUntil?.(tracker.flush());
  };
}

export function createErrorsRoute(
  tracker: Tracker,
  {
    getAddress,
    getUser,
    waitUntil,
  }: NextOptions & Omit<ReceiveOptions, "endpoint"> = {},
) {
  return async (request: Request): Promise<Response> => {
    const address = getAddress?.(request);
    const response = await tracker.receive(request, {
      ...(address !== undefined && { address }),
      ...(getUser !== undefined && { getUser: async () => getUser(request) }),
    });
    waitUntil?.(tracker.flush());
    return response;
  };
}
