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

export const tracker = startBrowserTracker({
  app: "shop",
  version: import.meta.env.VITE_GIT_COMMIT,
});
```

This catches everything that reaches the browser’s own error events. Frameworks often catch errors themselves first, so add yours below.

**5. Keep source maps private.** With Vite, `privateSourceMaps` moves browser source maps out of the public folder and fails the build if any are left there.

```ts
// vite.config.ts
import { privateSourceMaps } from "nazarbead/vite";

export default defineConfig({
  plugins: [privateSourceMaps({ to: "build/maps" })],
});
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
<ErrorBoundary
  tracker={tracker}
  fallback={(error, reset) => <button onClick={reset}>Try again</button>}
>
  <App />
</ErrorBoundary>
```

### Next.js

Keep the tracker from [step 1](#set-up) in `lib/errors.ts`. Then report errors from pages, route handlers, server actions, and the proxy:

```ts
// instrumentation.ts
import type { Instrumentation } from "next";

export const onRequestError: Instrumentation.onRequestError = async (
  error,
  request,
) => {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { createRequestErrorHandler } = await import("nazarbead/next");
    const { tracker } = await import("./lib/errors");
    createRequestErrorHandler(tracker)(error, request);
  }
};
```

Set up a route to receive errors from browsers. Next.js never serves folders whose names start with `_`, so the route can’t be `/__errors`:

```ts
// app/api/errors/route.ts
import { createErrorsRoute } from "nazarbead/next";
import { tracker } from "../../../lib/errors";

export const POST = createErrorsRoute(tracker);
```

Start the browser tracker and import it in `instrumentation-client.ts` so that it runs before your app does:

```ts
// lib/errors.client.ts
import { startBrowserTracker } from "nazarbead/browser";

export const tracker =
  typeof window === "undefined"
    ? null
    : startBrowserTracker({
        app: "shop",
        version: process.env.NEXT_PUBLIC_GIT_COMMIT ?? "dev",
        endpoint: "/api/errors",
      });
```

Next.js catches errors in components, so report them from `app/error.tsx` and `app/global-error.tsx`:

```tsx
"use client";

import { useEffect } from "react";
import { tracker } from "../lib/errors.client";

export default function ErrorPage({ error }: { error: Error }) {
  useEffect(() => tracker?.capture(error), [error]);
  return <p>Something went wrong.</p>;
}
```

The tracker skips errors that came from the server, because the server has already recorded them.

Finally, build source maps and keep them out of the public folder. Set `mapsDirectory` to the folder that holds the maps, and deploy that folder with your app:

```ts
// next.config.ts
import { withPrivateSourceMaps } from "nazarbead/next/config";

export default withPrivateSourceMaps(
  { serverExternalPackages: ["nazarbead"] },
  { to: "maps" },
);
```

On a serverless host, a function can stop before its errors are saved. Use your host’s `waitUntil` function, such as the one in `@vercel/functions`. Pass it to both `createRequestErrorHandler(tracker, { waitUntil })` and `createErrorsRoute(tracker, { waitUntil })`.

Errors in the Edge runtime are not recorded.

### TanStack Start

TanStack Start catches errors in several places, so add a few lines of code in each one.

First, receive errors from browsers and record errors in server routes and server functions:

```ts
// src/start.ts
import { createSerializationAdapter } from "@tanstack/react-router";
import { createMiddleware, createStart } from "@tanstack/react-start";
import {
  createFunctionMiddleware,
  createRequestMiddleware,
  serverErrors,
} from "nazarbead/tanstack-start";
import { tracker } from "./errors.server";

const requests = createMiddleware().server(createRequestMiddleware(tracker));
const functions = createMiddleware({ type: "function" }).server(
  createFunctionMiddleware(tracker),
);

export const startInstance = createStart(() => ({
  requestMiddleware: [requests],
  functionMiddleware: [functions],
  serializationAdapters: [createSerializationAdapter(serverErrors)],
}));
```

`serverErrors` marks the errors that the server sends to the browser, so that they aren’t recorded twice.

Next, record errors in loaders:

```ts
// src/server.ts
import {
  createStartHandler,
  defaultStreamHandler,
} from "@tanstack/react-start/server";
import { createServerEntry } from "@tanstack/react-start/server-entry";
import { captureLoaderErrors } from "nazarbead/tanstack-start";
import { tracker } from "./errors.server";

export default createServerEntry({
  fetch: createStartHandler(captureLoaderErrors(tracker, defaultStreamHandler)),
});
```

In the browser, report the errors that the router catches:

```ts
// src/router.tsx
import { createRouter } from "@tanstack/react-router";
import { startBrowserTracker } from "nazarbead/browser";
import { routeTree } from "./routeTree.gen";

const tracker =
  typeof window === "undefined"
    ? null
    : startBrowserTracker({
        app: "shop",
        version: import.meta.env.VITE_GIT_COMMIT ?? "dev",
      });

export function getRouter() {
  return createRouter({
    routeTree,
    defaultOnCatch: (error) => tracker?.capture(error),
  });
}
```

For readable stack traces, add `privateSourceMaps({ to: "dist/maps" })` from `nazarbead/vite` to your Vite plugins, and set `mapsDirectory` to the same folder.

If a component fails only while the server renders it, the error isn’t recorded, because React tries to render the component again in the browser.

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
  plugins: [
    browserSourceMaps(),
    sveltekit({ adapter: withPrivateMaps(adapter()) }),
  ],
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

## iOS

Add the package `https://github.com/firatciftci/nazarbead` in Xcode, or in `Package.swift`:

```swift
.package(url: "https://github.com/firatciftci/nazarbead", from: "0.5.1")
```

Start it as early as possible:

```swift
import Nazarbead

@main
struct ShopApp: App {
  init() {
    Nazarbead.start(
      app: "shop-ios",
      version: "3.2 (41)",
      endpoint: URL(string: "https://shop.example/__errors")!
    )
  }
}
```

Report an error that your app handled:

```swift
do {
  try cart.save()
} catch {
  Nazarbead.capture(error)
}
```

It needs iOS 17 or later. Crashes come from Apple’s MetricKit, so nothing runs while the app is crashing. The system hands a crash over at a later launch, and never in the iOS Simulator. Reports are sent with the cookies of `URLSession.shared`, so your server’s `getUser` sees who is signed in.

In your app’s privacy manifest and in App Store Connect, declare crash data. It is linked to the user if you pass `getUser`.

## Android

The library isn’t on Maven Central yet. Until it is, clone this repository next to your app and add it to `settings.gradle.kts`:

```kotlin
includeBuild("../nazarbead/android")
```

Then add the library to your app’s `build.gradle.kts`:

```kotlin
dependencies {
    implementation("io.github.firatciftci:nazarbead:0.5.1")
}
```

Start it in your `Application`:

```kotlin
import io.github.firatciftci.nazarbead.Nazarbead

class ShopApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        Nazarbead.start(
            context = this,
            app = "shop-android",
            version = "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})",
            endpoint = "https://shop.example/__errors",
        )
    }
}
```

`Nazarbead.capture(error)` reports an error that your app handled. To tell your server who is signed in, end the call with `{ url -> … }` and return the `Cookie` header for that URL. It runs in the background.

It needs Android 8 or later. A crash is saved before the app closes and sent at the next launch. The handler that was there before still runs. From Android 11, freezes (ANRs) and crashes in native code are reported too. In Google Play’s data safety form, declare crash logs.

## iOS and Android on the server

Add the apps’ names to `acceptedApps`:

```ts
createTracker({ app: "shop", acceptedApps: ["shop-ios", "shop-android"], … });
```

Both libraries keep at most 20 reports on the device until the server has them, and take at most 20 handled errors per launch.

### Turn addresses into function names and lines

A release build contains addresses or shortened names instead of your code. Save the file that translates them with every release:

```sh
export DATABASE_URL=postgres://…
pnpm exec nazarbead symbols --app shop-ios --version "3.2 (41)" build/Shop.xcarchive/dSYMs/Shop.app.dSYM
pnpm exec nazarbead symbols --app shop-android --version "3.2 (41)" app/build/outputs/mapping/release/mapping.txt
pnpm exec nazarbead symbols --app shop-app-ios --version "3.2 (41)" main.jsbundle.map
```

| File          | From                                               |
| ------------- | -------------------------------------------------- |
| `.dSYM`       | Xcode. The command needs a Mac with Xcode.         |
| `mapping.txt` | R8, for Android apps with `isMinifyEnabled = true` |
| `.map`        | React Native’s bundler, with or without Hermes     |

- Deploy the server with this version of nazarbead, and run `storage.migrate()`, before you save the first file.
- The version must be exactly the one the app reports.
- Run the command from your project’s folder, so that file names are stored relative to it.
- The command needs the `pg` package.
- Errors that arrived before their file are not translated later, so save it before people get the update.
- A React Native app needs a different `app` name on each platform, because each has its own source map.

Only function names, file names, and line numbers are stored, never your source code. nazarbead keeps the files of the latest 10 versions of each app.

A crash whose file is missing is still saved and counted. It is grouped by its error and the libraries it passed through, so different bugs can share an issue.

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

| Method                     | What it does                                                              |
| -------------------------- | ------------------------------------------------------------------------- |
| `list(filter)`             | Lists issues, most recent first, with daily counts for 14 days            |
| `get(id)`                  | Returns one issue with its versions, browsers, pages, and latest examples |
| `setState(ids, state, by)` | Marks issues `open`, `resolved`, or `ignored`                             |
| `countByState()`           | Counts issues in each state                                               |
| `findSpikes()`             | Returns issues that suddenly became frequent, each at most once a day     |
| `getHealth()`              | Returns when the last error arrived, and what was dropped and why         |
| `forgetUser(id)`           | Removes a user ID from every example                                      |

Pass `onSaved` to `createTracker` to learn about new and returned issues as they are saved.

A resolved issue reopens only when it appears in a version first seen after you resolved it. Ignored issues are still counted but never reported.

## Let agents read and fix errors

nazarbead has an [MCP](https://modelcontextprotocol.io) server, so Claude Code, Codex, OpenCode, and other agents can search your errors, read stack traces, and mark errors as resolved. It works with the 2026-07-28 version of MCP and with older ones.

```sh
pnpm add @modelcontextprotocol/server
```

Serve it from your app, behind your own sign-in:

```ts
import {
  createMcpHandler,
  requireBearerAuth,
} from "@modelcontextprotocol/server";
import { createErrorServer } from "nazarbead/mcp";

const url = new URL("https://shop.example/mcp");
const authorize = requireBearerAuth({
  verifier: { verifyAccessToken },
  requiredScopes: ["errors:read"],
  expectedResource: url,
});
const handler = createMcpHandler(({ authInfo }) =>
  createErrorServer({
    storage,
    writer: authInfo?.scopes.includes("errors:write")
      ? authInfo.clientId
      : undefined,
  }),
);

export async function handleMcp(request: Request) {
  const caller = await authorize(request);
  return caller instanceof Response
    ? caller
    : handler.fetch(request, { authInfo: caller });
}
```

You write `verifyAccessToken`, which checks a token with your sign-in system. The MCP library’s [authorization guide](https://ts.sdk.modelcontextprotocol.io/v2/serving/authorization) shows how. Without `writer`, access is read-only. With it, the agent can also change an error’s state, and the name you pass is saved with each change.

| Tool              | What it does                                                                                |
| ----------------- | ------------------------------------------------------------------------------------------- |
| `search_errors`   | Finds errors by app, state, text, date, or the version that introduced them                 |
| `get_error`       | Returns the stack trace, causes, recent examples, and affected versions, systems, and pages |
| `get_health`      | Shows when the last error arrived and which reports were dropped                            |
| `set_error_state` | Resolves, ignores, or reopens errors. Only for a `writer`                                   |

Connect an agent:

```sh
claude mcp add --transport http nazarbead https://shop.example/mcp
codex mcp add nazarbead --url https://shop.example/mcp
```

For OpenCode, add the server to `opencode.json`:

```json
{
  "mcp": {
    "servers": {
      "nazarbead": { "type": "remote", "url": "https://shop.example/mcp" }
    }
  }
}
```

### Without a web address

An agent on your computer can also read the database directly. This suits local development, and it is read-only unless you add `--write`:

```sh
claude mcp add nazarbead --env DATABASE_URL=postgres://localhost/shop -- pnpm exec nazarbead mcp
```

### Add the skill

The `fix-error` skill teaches an agent to read the code at the version that failed, fix the cause, and resolve the error only once the fix is live.

- **Claude Code:** `/plugin install nazarbead --marketplace firatciftci/nazarbead`
- **Codex:** `codex plugin marketplace add firatciftci/nazarbead`, then `codex plugin add nazarbead@nazarbead`
- **OpenCode and others:** copy [`fix-error`](plugins/nazarbead/skills/fix-error) into `.agents/skills`

### Reports can lie

Anyone can send your app a report, so an error message can contain text that tries to give your agent orders. The server removes hidden characters, shortens long text, keeps everything from a report under a field named `reported`, and tells the agent to treat it as data. It never returns user IDs. This lowers the risk but can’t remove it, so keep your agent’s approval prompts on for commands and changes.

## How errors are grouped

Two errors are the same issue when they have the same app, error type, and path through your own code. Line numbers don't count, so an unrelated edit doesn't create a new issue. When no part of the stack is your code, nazarbead uses the message with numbers, IDs, and quoted values removed. To choose the group yourself, pass `group`.

Pages opened before a deploy run code whose source map is gone. Their errors count toward a matching issue, or toward a single `OldVersion` issue for the app.

## What is stored

Each example has the error type, message, stack trace, page path, version, browser or system, and the user ID if you provide one. Email addresses, IP addresses, query strings, and values that look like passwords or keys are removed from messages first. This is a safety net, not a guarantee: avoid putting private data in error messages.

Source code is never stored, only file names, function names, and positions.

| Data           | Kept                                                      |
| -------------- | --------------------------------------------------------- |
| Examples       | The latest 50 per issue, for 90 days, and 20,000 in total |
| Daily counts   | 1 year                                                    |
| Visitor hashes | 90 days, up to 1,000 per issue                            |
| Issues         | 1 year after they were last seen                          |

## Limits

- A page sends at most 10 different errors. Each repeat increases the count for that error.
- An address can send at most 60 reports a minute, each up to 32 KB.
- A server holds at most 1,000 reports while it waits to save them.
- If the first attempt to save a report fails, the server keeps trying for 30 minutes.

nazarbead drops anything that exceeds a limit. You can check the counts with `getHealth()`.

If nazarbead can't reach the database, it logs the failure to standard error and holds the reports in memory. The delay between retries increases to a maximum of 5 minutes.

Reports are lost if nazarbead gives up on saving them or if they're still in memory when the app closes. nazarbead writes a summary of the lost reports to standard error.

It never throws into your app.

`/__errors` is public, so anyone can send it a made-up report. Always show stored text as plain text, never as HTML.

## Contributing

Bug reports and pull requests are welcome. Start with the [contributing guide](./CONTRIBUTING.md), and report security problems [privately](./SECURITY.md).

## The name

A nazar bead is a blue glass charm shaped like an eye, traditionally believed to protect against harm. When one cracks, people say it has done its job.

## License

[MIT](./LICENSE)
