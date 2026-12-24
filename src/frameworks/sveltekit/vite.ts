import { cpSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { assertNoMaps, moveMaps } from "../../maps.ts";

type Builder = {
  getClientDirectory: () => string;
  getBuildDirectory: (name: string) => string;
};

export function browserSourceMaps(): {
  name: string;
  config: () => {
    environments: { client: { build: { sourcemap: "hidden" } } };
  };
} {
  return {
    name: "nazarbead",
    config: () => ({
      environments: { client: { build: { sourcemap: "hidden" as const } } },
    }),
  };
}

export function withPrivateMaps<
  TAdapter extends { adapt: (builder: never) => unknown },
>(adapter: TAdapter, { out = "build" }: { out?: string } = {}): TAdapter {
  return {
    ...adapter,
    async adapt(builder: Builder) {
      const kept = resolve(builder.getBuildDirectory("nazarbead"));
      moveMaps(builder.getClientDirectory(), kept);
      await adapter.adapt(builder as never);
      assertNoMaps(resolve(out, "client"));
      if (existsSync(kept)) {
        cpSync(kept, resolve(out, "maps"), { recursive: true });
      }
    },
  };
}
