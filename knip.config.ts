import type { KnipConfig } from "knip";

const config: KnipConfig = {
  entry: [
    "src/{browser,cli,index,mcp,node,postgres,sentry,translate-worker,vite,workers}.ts",
    "src/frameworks/**/*.ts",
    "scripts/*.ts",
  ],
  ignoreFiles: ["changelogithub.config.ts"],
  ignoreBinaries: ["symbols"],
};

export default config;
