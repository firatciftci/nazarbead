const PACKAGES =
  /^.*\/(?:checkouts|Pods|node_modules)\/(?:\.pnpm\/[^/]+\/node_modules\/)?/u;

/** Makes a path relative to the project, or marks it with a leading slash when it belongs to someone else. */
export function sourcePath(path: string, root: string): string {
  const absolute = path.replaceAll("\\", "/");
  if (PACKAGES.test(absolute)) {
    return absolute.replace(PACKAGES, "/");
  }

  const folder = `${root.replaceAll("\\", "/").replace(/\/$/u, "")}/`;
  return absolute.startsWith(folder)
    ? absolute.slice(folder.length)
    : `/${absolute.split("/").at(-1) ?? ""}`;
}
