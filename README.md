<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/firatciftci/nazarbead/main/.github/assets/logo-dark.svg">
  <img src="https://raw.githubusercontent.com/firatciftci/nazarbead/main/.github/assets/logo.svg" alt="" width="128" height="128">
</picture>

# nazarbead

Error tracking without a separate service. nazarbead is a library that runs inside your app and keeps errors in the PostgreSQL database you already have. It works with any framework and has ready-made integrations for React, React Native, Expo, Vue, Svelte, SvelteKit, and Solid.

- Catches errors in browsers, on Node.js servers, and in scripts
- Groups occurrences of the same bug into one issue, even across deploys
- Translates minified stack traces on your own server, so your source maps never become public
- Reopens a resolved issue when it comes back in a newer version
- Counts affected visitors without storing their IP addresses
- Has no dependencies, and limits everything it sends and stores

nazarbead tracks only errors. It has no performance tracing, session replay, log search, or email. It also has no user interface: it gives you the queries and actions, and you build the page that fits your app.

> nazarbead is at 0.x. It works, but names and options may still change between minor versions.

## Install

```sh
pnpm add nazarbead
```

You need Node.js 22.18 or later and PostgreSQL 14 or later.

## Set up

nazarbead has two parts: a tracker on your server that saves errors, and a small script in your app that sends them there. Both work with any framework.

**1. Create the tracker.** Any PostgreSQL client with a `query(text, values)` method works, such as a `pg` pool.

```ts
// errors.server.ts
import { createTracker } from "nazarbead/node";
import { createPostgresStorage } from "nazarbead/postgres";
import pg from "pg";

export const storage = createPostgresStorage(
  new pg.Pool({ connectionString: process.env.DATABASE_URL }),
);

export const tracker = createTracker({
  app: "shop",
  version: process.env.GIT_COMMIT ?? "dev",
  storage,
  secret: process.env.ERRORS_SECRET,
  mapsDirectory: "build/maps",
});

tracker.exitOnCrash();
```

`version` must be the same on the server and in the browser and must change with every release. A Git commit works well. `secret` is any long random string. It keys the hashes that count visitors.

**2. Create the tables** before the app starts, for example in your deploy step. Running it again is safe.

```ts
await storage.migrate();
```

**3. Receive errors** at `/__errors`. Use the version that matches your server:

```ts
import { createMiddleware, createNodeMiddleware } from "nazarbead/node";

app.use(createNodeMiddleware(tracker)); // Express, Connect, and plain Node.js servers
app.use((c, next) => createMiddleware(tracker)(c.req.raw, next)); // servers built on Request and Response
```

If your server is behind a proxy, pass `getAddress` to return the visitor’s real address. Pass `getUser` to attach the signed-in user’s ID. You can also call `tracker.receive(request, { address })` from any route.

**4. Catch errors in the browser.**

```ts
// errors.client.ts
import { startBrowserTracker } from "nazarbead/browser";

export const tracker = startBrowserTracker({ app: "shop", version: import.meta.env.VITE_GIT_COMMIT });
```

This catches everything that reaches the browser’s own error events. Frameworks often catch errors themselves first, so add yours below.

**5. Keep source maps private.** With Vite, `privateSourceMaps` moves browser source maps out of the public folder and fails the build if any are left there.

```ts
// vite.config.ts
import { privateSourceMaps } from "nazarbead/vite";

export default defineConfig({ plugins: [privateSourceMaps({ to: "build/maps" })] });
```

With another bundler, build hidden source maps and move them into `mapsDirectory`, keeping the same paths as their public URLs.

## Frameworks

### React

```tsx
import { createRoot } from "react-dom/client";
import { createRootOptions, ErrorBoundary } from "nazarbead/react";
import { tracker } from "./errors.client";

createRoot(element, createRootOptions(tracker)).render(<App />);
```

Requires React 19. `createRootOptions` also works with `hydrateRoot`. When a framework creates the root for you, wrap your app in `ErrorBoundary` instead:

```tsx
<ErrorBoundary tracker={tracker} fallback={(error, reset) => <button onClick={reset}>Try again</button>}>
  <App />
</ErrorBoundary>
```

### React Native and Expo

```ts
import AsyncStorage from "@react-native-async-storage/async-storage";
import { startReactNativeTracker } from "nazarbead/react-native";

export const tracker = startReactNativeTracker({
  app: "shop-app",
  version: "3.2 (41)",
  endpoint: "https://shop.example/__errors",
  storage: AsyncStorage,
});
```

Call it before you register your app. It catches fatal errors and unhandled promise rejections in JavaScript and, with `storage`, keeps errors that could not be sent until the next start. `createRootOptions` does not apply here, but `ErrorBoundary` does. Add the app’s name to the server tracker’s `acceptedApps`. This part does not catch crashes in native code.

### Vue

```ts
import { createErrorsPlugin } from "nazarbead/vue";

createApp(App).use(createErrorsPlugin(tracker)).mount("#app");
```

An `errorHandler` that you set before the plugin keeps working. In Nuxt, call `nuxtApp.vueApp.use(createErrorsPlugin(tracker))` from a client plugin.

### Svelte 5

Svelte passes errors that a boundary catches to its `onerror`:

```svelte
<script>
  import { createBoundaryHandler } from "nazarbead/svelte";
  import { tracker } from "./errors.client";

  const onerror = createBoundaryHandler(tracker);
</script>

<svelte:boundary {onerror}>…</svelte:boundary>
```

### SvelteKit 3

SvelteKit has its own hooks, so these replace steps 3 to 5:

```ts
// src/hooks.server.ts
import { createErrorsHandle, createHandleError } from "nazarbead/sveltekit";

export const handle = createErrorsHandle(() => tracker);
export const handleError = createHandleError(() => tracker);
```

```ts
// src/hooks.client.ts
import { version } from "$app/env";
import { trackErrors } from "nazarbead/sveltekit/client";

export const { handleError } = trackErrors({ app: "shop", version });
```

```ts
// vite.config.ts
import { browserSourceMaps, withPrivateMaps } from "nazarbead/sveltekit/vite";

export default defineConfig({
  plugins: [browserSourceMaps(), sveltekit({ adapter: withPrivateMaps(adapter()) })],
});
```

Set SvelteKit’s `version.name` to your Git commit. With `@sveltejs/adapter-node`, add `process.on("sveltekit:shutdown", () => tracker.close())` to save waiting errors before a shutdown.

### Solid 2

```ts
import { configureClientErrors } from "solid-js";
import { createErrorHook } from "nazarbead/solid";

configureClientErrors({ onError: createErrorHook(tracker) });
```

In start mode, do the same on the server with `configureServerErrors` from `@solidjs/web` and your server tracker, and receive errors in `src/middleware.ts`:

```ts
import { createMiddleware } from "nazarbead/node";

export default [createMiddleware(tracker)];
```

## Cloudflare Workers

A Worker has no direct database connection, so it sends its errors to an app that has a tracker:

```ts
import { withErrors } from "nazarbead/workers";

export default withErrors(handler, {
  app: "shop-worker",
  endpoint: "https://shop.example/__errors",
  getVersion: (env) => env.CF_VERSION_METADATA.id,
});
```

The error is still thrown after it is reported. Add the Worker’s name to the tracker’s `acceptedApps`.

## Accept reports from Sentry’s libraries

An app that already uses a Sentry library, in any language, can report to nazarbead without code changes. Add the middleware to your server and point the app’s DSN at it:

```ts
import { createSentryMiddleware } from "nazarbead/sentry";

createSentryMiddleware(tracker, { projects: { "7": "shop-python" } });
```

```text
https://any-key@shop.example/7
```

Only errors and messages are kept. Performance data, replays, breadcrumbs, and request contents are ignored. Add each name in `projects` to the tracker’s `acceptedApps`. The key in the DSN is not checked.

## Report errors yourself

Pass errors that you handle to `capture`:

```ts
try {
  await sendReceipt(order);
} catch (error) {
  tracker.capture(error, { path: "/checkout", group: "receipts" });
}
```

In a script, call `await tracker.close()` before it ends so that waiting errors are saved.

## Read and handle issues

```ts
const issues = await storage.list({ state: "open", app: "shop" });
const issue = await storage.get(issues[0].id);
await storage.setState([issue.id], "resolved", "ada");
```

| Method | What it does |
| --- | --- |
| `list(filter)` | Lists issues, most recent first, with daily counts for 14 days |
| `get(id)` | Returns one issue with its versions, browsers, pages, and latest examples |
| `setState(ids, state, by)` | Marks issues `open`, `resolved`, or `ignored` |
| `countByState()` | Counts issues in each state |
| `findSpikes()` | Returns issues that suddenly became frequent, each at most once a day |
| `getHealth()` | Returns when the last error arrived, and what was dropped and why |
| `forgetUser(id)` | Removes a user ID from every example |

Pass `onSaved` to `createTracker` to learn about new and returned issues as they are saved.

A resolved issue reopens only when it appears in a version first seen after you resolved it. Ignored issues are still counted but never reported.

## How errors are grouped

Two errors are the same issue when they have the same app, error type, and path through your own code. Line numbers don't count, so an unrelated edit doesn't create a new issue. When no part of the stack is your code, nazarbead uses the message with numbers, IDs, and quoted values removed. To choose the group yourself, pass `group`.

Pages opened before a deploy run code whose source map is gone. Their errors count toward a matching issue, or toward a single `OldVersion` issue for the app.

## What is stored

Each example has the error type, message, stack trace, page path, version, browser or system, and the user ID if you provide one. Email addresses, IP addresses, query strings, and values that look like passwords or keys are removed from messages first. This is a safety net, not a guarantee: avoid putting private data in error messages.

Source code is never stored, only file names, function names, and positions.

| Data | Kept |
| --- | --- |
| Examples | The latest 50 per issue, for 90 days, and 20,000 in total |
| Daily counts | 1 year |
| Visitor hashes | 90 days, up to 1,000 per issue |
| Issues | 1 year after they were last seen |

## Limits

- A page sends at most 10 different errors. Repeats raise a count.
- An address can send 60 reports a minute, each up to 32 KB.
- A server holds at most 1,000 reports while it waits to save them.

Anything beyond a limit is dropped and counted in `getHealth()`. If the database can't be reached, nazarbead writes a summary of the lost errors to standard error and carries on. It never throws into your app.

`/__errors` is public, so anyone can send it a made-up report. Always show stored text as plain text, never as HTML.

## Contributing

Bug reports and pull requests are welcome. Start with the [contributing guide](./CONTRIBUTING.md), and report security problems [privately](./SECURITY.md).

## The name

A nazar bead is a blue glass charm shaped like an eye, traditionally believed to protect against harm. When one cracks, people say it has done its job.

## License

[MIT](./LICENSE)
