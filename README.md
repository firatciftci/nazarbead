# nazarbead

Error tracking without a separate service. nazarbead is a library that runs inside your app and keeps errors in the PostgreSQL database you already have.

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

## Set up a SvelteKit app

These steps are for SvelteKit 3 with `@sveltejs/adapter-node`.

**1. Create the tracker.** Any client with a `query(text, values)` method works, such as a `pg` pool.

```ts
// src/lib/server/errors.ts
import { version } from "$app/env";
import { DATABASE_URL, ERRORS_SECRET } from "$app/env/private";
import { createTracker } from "nazarbead/node";
import { createPostgresStorage } from "nazarbead/postgres";
import pg from "pg";

export const storage = createPostgresStorage(new pg.Pool({ connectionString: DATABASE_URL }));

export const tracker = createTracker({
  app: "shop",
  version,
  storage,
  secret: ERRORS_SECRET,
  mapsDirectory: "build/maps",
});

tracker.exitOnCrash();
process.on("sveltekit:shutdown", () => tracker.close());
```

`secret` is any long random string. It keys the hashes that count visitors.

**2. Catch server errors and receive browser errors.**

```ts
// src/hooks.server.ts
import { createErrorsHandle, createHandleError } from "nazarbead/sveltekit";
import { tracker } from "$lib/server/errors";

export const handle = createErrorsHandle(() => tracker);
export const handleError = createHandleError(() => tracker);
```

**3. Catch browser errors.**

```ts
// src/hooks.client.ts
import { version } from "$app/env";
import { trackErrors } from "nazarbead/sveltekit/client";

export const { handleError } = trackErrors({ app: "shop", version });
```

**4. Keep source maps private.** `withPrivateMaps` moves browser source maps out of the public folder and fails the build if any are left there.

```ts
// vite.config.ts
import adapter from "@sveltejs/adapter-node";
import { sveltekit } from "@sveltejs/kit/vite";
import { browserSourceMaps, withPrivateMaps } from "nazarbead/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [browserSourceMaps(), sveltekit({ adapter: withPrivateMaps(adapter()) })],
});
```

**5. Create the tables** before the app starts, for example in your deploy step. Running it again is safe.

```ts
await storage.migrate();
```

Set SvelteKit's `version.name` to your Git commit so that nazarbead can tell one release from the next.

## Use it without SvelteKit

`startBrowserTracker` from `nazarbead/browser` listens for uncaught errors on any page. On the server, pass requests for `/__errors` to `tracker.receive(request, { address })`, which takes and returns standard `Request` and `Response` objects.

Report an error yourself with `capture`:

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

## The name

A nazar bead is a blue glass charm shaped like an eye, traditionally believed to protect against harm. When one cracks, people say it has done its job.

## License

[MIT](./LICENSE)
