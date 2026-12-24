import { cpSync, existsSync, globSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

export function findMaps(directory: string): Array<string> {
  return existsSync(directory)
    ? globSync("**/*.map{,.br,.gz}", { cwd: directory })
    : [];
}

export function moveMaps(from: string, to: string): void {
  rmSync(to, { recursive: true, force: true });
  for (const file of findMaps(from)) {
    mkdirSync(dirname(join(to, file)), { recursive: true });
    cpSync(join(from, file), join(to, file));
    rmSync(join(from, file));
  }
}

export function assertNoMaps(directory: string): void {
  const leaked = findMaps(directory);
  if (leaked.length > 0) {
    throw new Error(
      `Source maps would be public: ${leaked.slice(0, 5).join(", ")}`,
    );
  }
}
