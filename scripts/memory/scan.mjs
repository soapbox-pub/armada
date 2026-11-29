#!/usr/bin/env node
/**
 * Every module-level Map and Set in src/ (outside tests): state that lives for the
 * whole session. Shared with `src/lib/moduleCaches.test.ts`.
 *
 *   node scripts/memory/scan.mjs            # list them
 *   node scripts/memory/scan.mjs --missing  # list those the ledger doesn't name yet
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const DECL = /^(?:export )?(?:const|let) (\w+)(?::[^=]+)? = new (Map|Set)\b/;

export function moduleCaches(root) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, name.name);
      if (name.isDirectory()) {
        if (name.name !== "test") walk(path);
      } else if (/\.tsx?$/.test(name.name) && !/\.(test|perf\.test)\.tsx?$/.test(name.name) && !name.name.endsWith(".d.ts")) {
        readFileSync(path, "utf8").split("\n").forEach((line, i) => {
          const m = DECL.exec(line);
          if (m) out.push({ id: `${relative(root, path)}#${m[1]}`, kind: m[2], line: i + 1 });
        });
      }
    }
  };
  walk(join(root, "src"));
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const root = new URL("../..", import.meta.url).pathname;
  const found = moduleCaches(root);
  const ledger = JSON.parse(readFileSync(join(root, "scripts/memory/module-caches.json"), "utf8"));
  for (const c of found) if (!process.argv.includes("--missing") || !(c.id in ledger)) console.log(`${c.id}:${c.line} (${c.kind})`);
}
