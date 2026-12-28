import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const source = await readFile("panel.js");
const hash = createHash("sha256")
  .update(`index.js\0${source.length}\0`)
  .update(source)
  .digest("hex");
const dir = `dist/control-ui/${hash}`;
await rm("dist/control-ui", { recursive: true, force: true });
await mkdir(dir, { recursive: true });
await writeFile(`${dir}/index.js`, source);
const path = "openclaw.plugin.json";
const manifest = JSON.parse(await readFile(path, "utf8"));
manifest.controlUi.entry = `${dir}/index.js`;
await writeFile(path, JSON.stringify(manifest, null, 2) + "\n");
