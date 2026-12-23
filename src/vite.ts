import { cpSync, existsSync, globSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

type Builder = { getClientDirectory: () => string; getBuildDirectory: (name: string) => string };
type Adapter<TBuilder> = { name: string; adapt: (builder: TBuilder) => void | Promise<void> };

function findMaps(directory: string): Array<string> {
  return existsSync(directory)
    ? globSync("**/*.map{,.br,.gz}", { cwd: directory })
    : [];
}

export function browserSourceMaps() {
  return {
    name: "nazarbead",
    config: () => ({ environments: { client: { build: { sourcemap: "hidden" as const } } } }),
  };
}

export function withPrivateMaps<TBuilder extends Builder, TAdapter extends Adapter<TBuilder>>(
  adapter: TAdapter,
  { out = "build" }: { out?: string } = {},
): TAdapter {
  return {
    ...adapter,
    async adapt(builder: TBuilder) {
      const client = builder.getClientDirectory();
      const kept = resolve(builder.getBuildDirectory("nazarbead"));
      rmSync(kept, { recursive: true, force: true });
      for (const file of findMaps(client)) {
        mkdirSync(dirname(join(kept, file)), { recursive: true });
        cpSync(join(client, file), join(kept, file));
        rmSync(join(client, file));
      }

      await adapter.adapt(builder);
      const leaked = findMaps(resolve(out, "client"));
      if (leaked.length > 0) {
        throw new Error(`Source maps would be public: ${leaked.slice(0, 5).join(", ")}`);
      }

      if (existsSync(kept)) {
        cpSync(kept, resolve(out, "maps"), { recursive: true });
      }
    },
  };
}
