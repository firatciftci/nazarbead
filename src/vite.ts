import { resolve } from "node:path";
import { assertNoMaps, moveMaps } from "./maps.ts";

type ViteConfig = {
  root: string;
  build: { outDir: string };
  environments?: Record<string, { build: { outDir: string } } | undefined>;
};

export function privateSourceMaps({
  to,
  publicDirectory,
}: {
  to: string;
  publicDirectory?: string;
}): {
  name: string;
  apply: "build";
  config: () => {
    environments: { client: { build: { sourcemap: "hidden" } } };
  };
  configResolved({ root, build, environments }: ViteConfig): void;
  closeBundle: {
    order: "post";
    sequential: boolean;
    handler(this: { environment?: { name: string } }): void;
  };
} {
  let from = "";
  return {
    name: "nazarbead",
    apply: "build" as const,
    config: () => ({
      environments: { client: { build: { sourcemap: "hidden" as const } } },
    }),
    configResolved({ root, build, environments }: ViteConfig) {
      from = resolve(
        root,
        publicDirectory ?? environments?.client?.build.outDir ?? build.outDir,
      );
      to = resolve(root, to);
    },
    closeBundle: {
      order: "post" as const,
      sequential: true,
      handler(this: { environment?: { name: string } }) {
        if (
          this.environment !== undefined &&
          this.environment.name !== "client"
        ) {
          return;
        }

        moveMaps(from, to);
        assertNoMaps(from);
      },
    },
  };
}
