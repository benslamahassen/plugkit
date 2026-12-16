import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { packageName, scaffoldFiles } from "./templates.js";

export async function runCreate(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      core: { type: "string" },
      name: { type: "string" },
    },
  });
  const dirArg = positionals[0];
  if (!dirArg) throw new Error("Usage: create-plugkit <directory> [--name <name>] [--core <path>]");
  const target = path.resolve(dirArg);
  if (target === path.parse(target).root)
    throw new Error("Refusing to scaffold the filesystem root");
  const name = packageName(values.name ?? path.basename(target));
  await mkdir(target, { recursive: true });
  const existing = await readdir(target);
  if (existing.length > 0) throw new Error(`Directory is not empty: ${target}`);
  const coreDependency = values.core ? fileDependency(target, values.core) : "^0.1.0";
  const testingDependency = values.core
    ? fileDependency(target, path.resolve(values.core, "../testing"))
    : "^0.1.0";
  const files = scaffoldFiles({ name, coreDependency, testingDependency });
  for (const [file, contents] of Object.entries(files)) {
    const full = path.join(target, file);
    if (!full.startsWith(target + path.sep) && full !== target)
      throw new Error("Refusing to write outside the target");
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, contents, { encoding: "utf8", flag: "wx" });
  }
  process.stdout.write(`Created ${name} in ${target}\n`);
}

function fileDependency(fromDir: string, dependencyPath: string): string {
  const relative = path.relative(fromDir, path.resolve(dependencyPath)).split(path.sep).join("/");
  return `file:${relative.startsWith(".") ? relative : `./${relative}`}`;
}
