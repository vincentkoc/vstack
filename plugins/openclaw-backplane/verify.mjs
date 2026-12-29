import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { mkdir } from "node:fs/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MAX_SEXP_BYTES = 8 * 1024 * 1024;
const MAX_SEXP_TOKENS = 600_000;

export function parseSexp(source) {
  if (typeof source !== "string" || Buffer.byteLength(source, "utf8") > MAX_SEXP_BYTES) {
    throw new Error("KiCad document exceeds safe verification size limit");
  }
  const stack = [[]];
  let i = 0;
  let tokens = 0;
  const n = source.length;
  while (i < n) {
    const ch = source.charCodeAt(i);
    if (ch <= 32) {
      i++;
      continue;
    }
    if (++tokens > MAX_SEXP_TOKENS) throw new Error("KiCad document exceeds token limit");
    if (ch === 40) {
      const list = [];
      stack[stack.length - 1].push(list);
      stack.push(list);
      i++;
    } else if (ch === 41) {
      if (stack.length <= 1) throw new Error("Unbalanced S-expression");
      stack.pop();
      i++;
    } else if (ch === 34) {
      i++;
      let str = "";
      while (i < n) {
        const c = source.charCodeAt(i++);
        if (c === 34) break;
        if (c === 92 && i < n) {
          const next = source[i++];
          str += next === "n" ? "\n" : next === "t" ? "\t" : next === "r" ? "\r" : next;
        } else {
          str += String.fromCharCode(c);
        }
      }
      stack[stack.length - 1].push(str);
    } else {
      const start = i;
      while (i < n) {
        const c = source.charCodeAt(i);
        if (c <= 32 || c === 40 || c === 41) break;
        i++;
      }
      stack[stack.length - 1].push(source.slice(start, i));
    }
  }
  if (stack.length !== 1) throw new Error("Unclosed S-expression");
  return stack[0][0] ?? null;
}

function childVal(list, key) {
  if (!Array.isArray(list)) return null;
  for (let i = 1; i < list.length; i++) {
    const item = list[i];
    if (Array.isArray(item) && item[0] === key) return item[1] ?? null;
  }
  return null;
}

function childProp(list, propName) {
  if (!Array.isArray(list)) return null;
  for (let i = 1; i < list.length; i++) {
    const item = list[i];
    if (Array.isArray(item) && item[0] === "property" && item[1] === propName) {
      return typeof item[2] === "string" ? item[2] : null;
    }
  }
  return null;
}

export function inspectSchematic(source) {
  const root = parseSexp(source);
  if (!Array.isArray(root) || root[0] !== "kicad_sch") {
    throw new Error("Not a valid KiCad S-expression schematic");
  }
  const version = childVal(root, "version");
  const generator = childVal(root, "generator");
  const generatorVersion = childVal(root, "generator_version");
  const components = [];
  const powerSymbols = [];
  const labels = new Set();

  for (let i = 1; i < root.length; i++) {
    const item = root[i];
    if (!Array.isArray(item)) continue;
    const tag = item[0];
    if (tag === "symbol") {
      const libId = childVal(item, "lib_id");
      if (!libId) continue;
      const ref = childProp(item, "Reference") ?? "";
      const value = childProp(item, "Value") ?? "";
      const footprint = childProp(item, "Footprint") ?? "";
      const dnp = childVal(item, "dnp") === "yes";
      const inBom = childVal(item, "in_bom") !== "no";
      const entry = { ref, value, footprint, libId, dnp, inBom };
      if (ref.startsWith("#")) powerSymbols.push(entry);
      else components.push(entry);
    } else if (
      (tag === "label" || tag === "global_label" || tag === "hierarchical_label") &&
      typeof item[1] === "string"
    ) {
      labels.add(item[1]);
    }
  }

  components.sort((a, b) => a.ref.localeCompare(b.ref, undefined, { numeric: true }));
  return {
    version: version ? Number(version) || version : null,
    generator,
    generatorVersion,
    components,
    powerSymbolCount: powerSymbols.length,
    labels: [...labels].sort(),
  };
}

export function inspectPcb(source) {
  const root = parseSexp(source);
  if (!Array.isArray(root) || root[0] !== "kicad_pcb") {
    throw new Error("Not a valid KiCad S-expression PCB");
  }
  const version = childVal(root, "version");
  const generator = childVal(root, "generator");
  const generatorVersion = childVal(root, "generator_version");
  const footprints = [];
  let tracks = 0;
  let vias = 0;
  let zones = 0;
  let nets = 0;

  for (let i = 1; i < root.length; i++) {
    const item = root[i];
    if (!Array.isArray(item)) continue;
    const tag = item[0];
    if (tag === "footprint") {
      const ref =
        childProp(item, "Reference") ??
        item.find((x) => Array.isArray(x) && x[0] === "fp_text" && x[1] === "reference")?.[2] ??
        "";
      const value =
        childProp(item, "Value") ??
        item.find((x) => Array.isArray(x) && x[0] === "fp_text" && x[1] === "value")?.[2] ??
        "";
      const layer = childVal(item, "layer") ?? "";
      footprints.push({ ref, value, layer, name: typeof item[1] === "string" ? item[1] : "" });
    } else if (tag === "segment" || tag === "arc") {
      tracks++;
    } else if (tag === "via") {
      vias++;
    } else if (tag === "zone") {
      zones++;
    } else if (tag === "net") {
      nets++;
    }
  }
  footprints.sort((a, b) => a.ref.localeCompare(b.ref, undefined, { numeric: true }));
  return {
    version: version ? Number(version) || version : null,
    generator,
    generatorVersion,
    footprintCount: footprints.length,
    footprints,
    tracks,
    vias,
    zones,
    nets,
  };
}

function majorVersion(ver) {
  const m = typeof ver === "string" ? ver.match(/^(\d+)/) : null;
  return m ? Number(m[1]) : null;
}

async function detectKicadVersion(bin, signal) {
  const { stdout } = await execFileAsync(bin, ["--version"], {
    timeout: 5000,
    signal,
    encoding: "utf8",
  });
  return stdout.trim().split(/\s+/)[0] || "";
}

export async function runKicadCliCheck({
  kind,
  filePath,
  fileGeneratorVersion,
  fileVersion,
  outDir,
  kicadCli = process.env.BACKPLANE_KICAD_CLI || "kicad-cli",
  signal,
}) {
  let localVersion;
  try {
    localVersion = await detectKicadVersion(kicadCli, signal);
  } catch (err) {
    if (err?.code === "ENOENT") {
      return { status: "unavailable", reason: `kicad-cli not found (${kicadCli})` };
    }
    return { status: "error", reason: err?.message || "kicad-cli version probe failed" };
  }

  const outFile = join(outDir, `${kind}-${basename(filePath)}.json`);
  const args =
    kind === "erc"
      ? ["sch", "erc", "--format", "json", "--output", outFile, filePath]
      : ["pcb", "drc", "--format", "json", "--output", outFile, filePath];

  try {
    await execFileAsync(kicadCli, args, { timeout: 30_000, signal, encoding: "utf8" });
  } catch (err) {
    const fileMajor = majorVersion(fileGeneratorVersion);
    const localMajor = majorVersion(localVersion);
    if (fileMajor && localMajor && fileMajor > localMajor) {
      return {
        status: "version_mismatch",
        localVersion,
        fileGeneratorVersion,
        fileVersion,
        reason: `File was written by KiCad ${fileGeneratorVersion}, newer than local kicad-cli ${localVersion}. Install KiCad ${fileMajor}+ or configure kicadCliPath for local ${kind.toUpperCase()}.`,
      };
    }
    // kicad-cli returns exit code 5 when violations are found with --exit-code-violations;
    // check if report JSON was still written before declaring execution error.
    let raw = null;
    try {
      raw = await readFile(outFile, "utf8");
    } catch {
      raw = null;
    }
    if (!raw) {
      return {
        status: "error",
        localVersion,
        exitCode: err?.code ?? null,
        reason: String(err?.stderr || err?.message || "kicad-cli failed").trim().slice(0, 400),
      };
    }
  }

  const report = JSON.parse(await readFile(outFile, "utf8"));
  const rawViolations =
    kind === "erc"
      ? (report.sheets ?? []).flatMap((s) =>
          (s.violations ?? []).map((v) => ({ ...v, sheet: s.path || "/" })),
        )
      : report.violations ?? [];
  const unconnected = kind === "drc" ? (report.unconnected_items ?? []).length : 0;
  let errors = 0;
  let warnings = 0;
  const violations = [];
  for (const v of rawViolations) {
    if (v.severity === "error") errors++;
    else if (v.severity === "warning") warnings++;
    if (violations.length < 50) {
      violations.push({
        type: v.type || "",
        severity: v.severity || "",
        description: v.description || "",
        ...(v.sheet ? { sheet: v.sheet } : {}),
        items: Array.isArray(v.items)
          ? v.items.slice(0, 4).map((it) => it?.description || "").filter(Boolean)
          : [],
      });
    }
  }
  return {
    status: "ok",
    localVersion,
    errors,
    warnings,
    unconnected,
    totalViolations: rawViolations.length,
    violations,
  };
}

function extractReportedMeasurement(entries, measure) {
  if (!Array.isArray(entries) || !measure) return null;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e?.kind !== "assistant" || typeof e.text !== "string") continue;
    const text = e.text.trim();
    let data;
    try {
      data = JSON.parse(text.match(/^```json\s+([\s\S]*?)\s*```$/i)?.[1] ?? text);
    } catch {
      continue;
    }
    const rows = Array.isArray(data?.results) ? data.results : [data];
    const value = rows.at(-1)?.run?.measures?.[measure];
    if (Number.isFinite(value)) {
      return {
        source: "reported_kicad_sim",
        entryId: e.id,
        measure,
        value,
      };
    }
  }
  return null;
}

export async function verifyThread({
  client,
  threadId,
  paths,
  kicadCli,
  expectComponents = [],
  expectMaxErcErrors,
  expectMaxDrcErrors,
  expectFilesModified = [],
  measure,
  minimum,
  maximum,
  runCli = true,
  signal,
}) {
  const [git, found, diff] = await Promise.all([
    client.gitStatus(threadId),
    Array.isArray(paths) && paths.length ? Promise.resolve({ files: [] }) : client.findFiles(threadId, ""),
    client.diff(threadId),
  ]);

  const rawTargets = Array.isArray(paths) && paths.length ? paths : found.files;
  const kicadFiles = [...new Set(rawTargets)]
    .filter((f) => typeof f === "string" && /\.(kicad_sch|kicad_pcb|kicad_pro)$/i.test(f))
    .slice(0, 16);

  const loaded = [];
  for (const relPath of kicadFiles) {
    const file = await client.loadFile(threadId, relPath);
    if (!file.binary && !file.truncated) loaded.push(file);
  }

  const schematics = [];
  const pcbs = [];
  const tempRoot = runCli && loaded.length ? await mkdtemp(join(tmpdir(), "bp-verify-")) : null;

  try {
    if (tempRoot) {
      for (const file of loaded) {
        const dest = join(tempRoot, file.path);
        await mkdir(dirname(dest), { recursive: true });
        await writeFile(dest, file.text, "utf8");
      }
    }

    for (const file of loaded) {
      if (file.path.endsWith(".kicad_sch")) {
        const parsed = inspectSchematic(file.text);
        const erc = tempRoot
          ? await runKicadCliCheck({
              kind: "erc",
              filePath: join(tempRoot, file.path),
              fileGeneratorVersion: parsed.generatorVersion,
              fileVersion: parsed.version,
              outDir: tempRoot,
              kicadCli,
              signal,
            })
          : { status: "skipped" };
        schematics.push({
          path: file.path,
          sha: file.sha,
          size: file.size,
          ...parsed,
          erc,
        });
      } else if (file.path.endsWith(".kicad_pcb")) {
        const parsed = inspectPcb(file.text);
        const drc = tempRoot
          ? await runKicadCliCheck({
              kind: "drc",
              filePath: join(tempRoot, file.path),
              fileGeneratorVersion: parsed.generatorVersion,
              fileVersion: parsed.version,
              outDir: tempRoot,
              kicadCli,
              signal,
            })
          : { status: "skipped" };
        pcbs.push({
          path: file.path,
          sha: file.sha,
          size: file.size,
          ...parsed,
          drc,
        });
      }
    }
  } finally {
    if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
  }

  const allComponents = new Map();
  for (const sch of schematics) {
    for (const comp of sch.components) allComponents.set(comp.ref, comp);
  }

  const assertions = [];
  let failed = false;
  let incomplete = false;

  for (const expected of expectComponents) {
    const actual = allComponents.get(expected.ref);
    if (!actual) {
      failed = true;
      assertions.push({
        check: `component:${expected.ref}`,
        status: "fail",
        expected,
        actual: null,
        reason: `Reference ${expected.ref} not found in saved schematic`,
      });
      continue;
    }
    const valueOk = expected.value === undefined || actual.value === expected.value;
    const fpOk = expected.footprint === undefined || actual.footprint === expected.footprint;
    if (valueOk && fpOk) {
      assertions.push({ check: `component:${expected.ref}`, status: "pass", expected, actual });
    } else {
      failed = true;
      assertions.push({
        check: `component:${expected.ref}`,
        status: "fail",
        expected,
        actual,
        reason: `Expected ${expected.ref}=${expected.value ?? actual.value}, observed ${actual.value}`,
      });
    }
  }

  const modifiedFiles = Object.keys(git.badges || {});
  for (const reqFile of expectFilesModified) {
    const ok = modifiedFiles.includes(reqFile);
    if (!ok) failed = true;
    assertions.push({
      check: `modified:${reqFile}`,
      status: ok ? "pass" : "fail",
      expected: reqFile,
      actual: modifiedFiles,
    });
  }

  if (Number.isInteger(expectMaxErcErrors)) {
    if (!schematics.length) {
      incomplete = true;
      assertions.push({ check: "erc", status: "incomplete", reason: "No .kicad_sch files found" });
    }
    for (const sch of schematics) {
      if (sch.erc.status === "ok") {
        const ok = sch.erc.errors <= expectMaxErcErrors;
        if (!ok) failed = true;
        assertions.push({
          check: `erc:${sch.path}`,
          status: ok ? "pass" : "fail",
          expectedMax: expectMaxErcErrors,
          actualErrors: sch.erc.errors,
          warnings: sch.erc.warnings,
        });
      } else {
        incomplete = true;
        assertions.push({
          check: `erc:${sch.path}`,
          status: "incomplete",
          reason: sch.erc.reason || sch.erc.status,
        });
      }
    }
  }

  if (Number.isInteger(expectMaxDrcErrors)) {
    if (!pcbs.length) {
      incomplete = true;
      assertions.push({ check: "drc", status: "incomplete", reason: "No .kicad_pcb files found" });
    }
    for (const pcb of pcbs) {
      if (pcb.drc.status === "ok") {
        const ok = pcb.drc.errors <= expectMaxDrcErrors && pcb.drc.unconnected === 0;
        if (!ok) failed = true;
        assertions.push({
          check: `drc:${pcb.path}`,
          status: ok ? "pass" : "fail",
          expectedMax: expectMaxDrcErrors,
          actualErrors: pcb.drc.errors,
          unconnected: pcb.drc.unconnected,
        });
      } else {
        incomplete = true;
        assertions.push({
          check: `drc:${pcb.path}`,
          status: "incomplete",
          reason: pcb.drc.reason || pcb.drc.status,
        });
      }
    }
  }

  let measurement = null;
  if (measure) {
    const page = await client.readThread(threadId);
    measurement = extractReportedMeasurement(page.entries, measure);
    if (!measurement) {
      failed = true;
      assertions.push({
        check: `measure:${measure}`,
        status: "fail",
        reason: `No valid reported kicad_sim measurement for ${measure}`,
      });
    } else {
      const minOk = minimum === undefined || measurement.value >= minimum;
      const maxOk = maximum === undefined || measurement.value <= maximum;
      if (!minOk || !maxOk) failed = true;
      assertions.push({
        check: `measure:${measure}`,
        status: minOk && maxOk ? "pass" : "fail",
        source: measurement.source,
        value: measurement.value,
        minimum,
        maximum,
      });
    }
  }

  const verdict = failed ? "fail" : incomplete ? "incomplete" : "pass";
  const failedItems = assertions.filter((a) => a.status === "fail");
  const steeringHint = failedItems.length
    ? `Verification failed (${failedItems.length} check(s)): ${failedItems
        .map((a) => a.reason || `${a.check} failed`)
        .join("; ")}. Fix the saved KiCad files and re-run checks.`
    : null;

  return {
    threadId,
    verdict,
    git: {
      repo: git.repo,
      branch: git.branch,
      head: git.head,
      modifiedFiles,
      diffBytes: diff.bytes,
      diffTruncated: diff.truncated,
    },
    schematics,
    pcbs,
    measurement,
    assertions,
    steeringHint,
  };
}
