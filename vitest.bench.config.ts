import path from "node:path";

import { defineConfig } from "vitest/config";

import { buildConfigPlugin } from "./src/build/buildConfig";

/** Long-running comparisons (`src/bench/**`), never part of `npm run test`. */
export default defineConfig({
  plugins: [buildConfigPlugin()],
  resolve: { alias: [{ find: "@", replacement: path.resolve(import.meta.dirname, "./src") }] },
  test: {
    environment: "node",
    globals: true,
    setupFiles: "./src/test/setup.ts",
    include: ["src/bench/**/*.bench.ts"],
    testTimeout: 6 * 3600_000,
    hookTimeout: 600_000,
    pool: "forks",
    maxWorkers: 1,
  },
});
