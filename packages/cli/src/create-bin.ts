#!/usr/bin/env node
import { runCreate } from "./create.js";

try {
  await runCreate(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : "Command failed"}\n`);
  process.exitCode = 1;
}
