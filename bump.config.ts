import { defineConfig } from "bumpp";

export default defineConfig({
  commit: "bump: release v",
  files: ["package.json", "README.md"],
  preid: "next",
});
