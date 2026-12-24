# Contributing to nazarbead

Thanks for helping. nazarbead is a small project, so every bug report, documentation fix, and pull request makes a real difference.

Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Ways to help

- **Report a bug.** Open an issue with what you expected, what happened, and the smallest code that shows the problem. Remove anything private from error reports before you paste them.
- **Suggest an idea.** Open an issue that describes the problem you want solved, not only the solution. nazarbead tracks only errors, so performance tracing, session replay, log search, and email are out of scope.
- **Send code.** Small fixes can go straight to a pull request. For new features and larger changes, open an issue first so we can agree on the approach before you put in the work.

Please don’t report security problems in public issues. Follow the [security policy](SECURITY.md) instead.

## Setting up

You need the Node.js version in `.node-version`, pnpm, and a local PostgreSQL server.

```sh
pnpm install
pnpm build
```

| Command           | What it does                                                                       |
| ----------------- | ---------------------------------------------------------------------------------- |
| `pnpm build`      | Builds the package into `dist` and checks it with publint and Are the Types Wrong? |
| `pnpm check`      | Checks types                                                                       |
| `pnpm lint`       | Runs knip and ESLint                                                               |
| `pnpm lint:fix`   | Runs knip and ESLint and applies their fixes                                       |
| `pnpm format`     | Checks formatting with oxfmt                                                       |
| `pnpm format:fix` | Formats every file with oxfmt                                                      |
| `pnpm test`       | Runs the tests                                                                     |

The tests create temporary databases on `postgres://postgres@localhost:5432/postgres` and drop them afterward. To use another server, set `NAZARBEAD_TEST_SERVER`.

## Making a change

- **Never harm the app.** nazarbead must not throw into, block, or noticeably slow the app it watches. Anything that can fail needs a test that makes it fail.
- **Keep the core neutral.** Code for one framework belongs in `src/frameworks/`, and the core must not import it.
- **Protect private data.** Anything new that is stored needs a reason, a limit, and a line in the README.
- **Treat reports as hostile.** Anyone can send one, so check and limit every field.
- **Keep `samples/` as the contract.** Every language must produce or accept exactly those reports.
- **Keep grouping stable.** A change to grouping splits existing issues, so it needs a new `GROUPING_VERSION`.
- **Don’t edit past migrations.** Add a new one at the end of the list in `src/postgres.ts`.
- **Keep it lean.** Prefer the simplest change that works. The package has no runtime dependencies, so ask before adding one.
- **Write strict TypeScript.** Don’t use `any`, and prefer `Array<T>` over `T[]`.
- **Don’t add comments for what the code says.** Comment only what a careful reader couldn’t work out alone.
- **Write in American English.**

## Opening a pull request

- Keep each pull request to one change, with tests.
- Run `pnpm check`, `pnpm lint`, `pnpm format`, and `pnpm test` before you push. CI runs them too, along with the Swift and Kotlin tests.
- Title it in the [Conventional Commits](https://www.conventionalcommits.org) style: a type, an optional scope, then a short imperative summary, such as `fix(vue): keep the previous error handler`. Pull requests are always squash-merged, so the title becomes the commit message on `main`. A check fails until the title starts with one of these types:

  | Type       | Use it for                                   |
  | ---------- | -------------------------------------------- |
  | `feat`     | Something new for people using nazarbead     |
  | `fix`      | A bug fix                                    |
  | `perf`     | A speedup with no change in behavior         |
  | `refactor` | Restructured code with no change in behavior |
  | `docs`     | The README and other documentation           |
  | `style`    | Formatting only                              |
  | `test`     | Tests and benchmarks                         |
  | `build`    | Dependencies, packaging and build tooling    |
  | `ci`       | GitHub Actions and Renovate                  |
  | `chore`    | Anything else, such as release commits       |
  | `revert`   | Undoing an earlier commit                    |

  Add `!` after the type or scope (`feat!: …`) for a change that breaks existing code or stored data.

Titles that start with `feat`, `fix`, `refactor`, `test`, `docs`, or `chore` also appear in the release notes.

## Releasing

Only the maintainer makes releases, so don’t change the version in your pull request. Releases come from `main`:

1. Run `pnpm release` and choose the version. The command updates the version in `package.json` and the README. It then commits the change, creates a tag, and pushes both.
2. Pushing the tag starts the Release workflow. It writes the GitHub release notes from the commit history and attaches the package to the release. It also stages the package on npm through trusted publishing, so no npm token is stored in the repository.
3. Approve the staged version on npmjs.com to publish it.

## License

By contributing, you agree that your contributions are licensed under the project’s [MIT License](LICENSE).
