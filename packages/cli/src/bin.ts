#!/usr/bin/env node
import { runCreate } from "./create.js";
import { runInspect } from "./inspect.js";

const [command, ...rest] = process.argv.slice(2);

try {
  if (command === "inspect") await runInspect(rest);
  else if (command === "create") await runCreate(rest);
  else if (command && !command.startsWith("-")) await runCreate([command, ...rest]);
  else {
    process.stderr.write("Usage: plugkit create <directory> | plugkit inspect --url <mcp-url>\n");
    process.exitCode = 1;
  }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : "Command failed"}\n`);
  process.exitCode = 1;
}
