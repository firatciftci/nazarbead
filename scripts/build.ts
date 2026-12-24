import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import process from "node:process";
import { rolldown } from "rolldown";

process.chdir(new URL("..", import.meta.url).pathname);

const bundle = await rolldown({
  input: "src/translate-worker.ts",
  platform: "node",
});
const { output } = await bundle.generate({ format: "cjs", minify: true });
writeFileSync(
  "src/translate-worker.generated.ts",
  `export const WORKER_SOURCE: string = ${JSON.stringify(output[0].code)};\n`,
);

if (process.argv[2] !== "worker") {
  rmSync("dist", { recursive: true, force: true });
  execFileSync("node_modules/.bin/tsc", ["-p", "tsconfig.build.json"], {
    stdio: "inherit",
  });
  rmSync("dist/translate-worker.js", { force: true });
}
