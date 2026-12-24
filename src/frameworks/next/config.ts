import { cpSync, existsSync, globSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { assertNoMaps, moveMaps } from "../../maps.ts";

type Build = { distDir: string; projectDir: string };

type NextConfig = {
  productionBrowserSourceMaps?: boolean;
  compiler?: { runAfterProductionCompile?: (build: Build) => Promise<void> };
};

/** Turbopack names a map after the map's own content, so only the script's last line tells which map it has. */
function nameMapsAfterScripts(directory: string): void {
  const renamed = new Set<string>();
  const scripts = globSync("**/*.js", { cwd: directory });
  for (const file of scripts) {
    const script = join(directory, file);
    const name = /\n\/\/# sourceMappingURL=(\S+)\s*$/u.exec(
      readFileSync(script, "utf8"),
    )?.[1];
    if (name === undefined) {
      continue;
    }

    const map = join(dirname(script), decodeURIComponent(name));
    if (map === `${script}.map` || !existsSync(map)) {
      continue;
    }

    cpSync(map, `${script}.map`);
    renamed.add(map);
  }

  for (const map of renamed) {
    rmSync(map);
  }
}

/** Builds source maps for the browser's code and moves them to `to`, where Next.js does not serve them. */
export function withPrivateSourceMaps<TConfig extends NextConfig>(
  config: TConfig,
  { to }: { to: string },
): TConfig {
  return {
    ...config,
    productionBrowserSourceMaps: true,
    compiler: {
      ...config.compiler,
      async runAfterProductionCompile(build: Build) {
        await config.compiler?.runAfterProductionCompile?.(build);
        const from = resolve(build.projectDir, build.distDir, "static");
        nameMapsAfterScripts(from);
        moveMaps(from, join(resolve(build.projectDir, to), "_next", "static"));
        assertNoMaps(from);
      },
    },
  };
}
