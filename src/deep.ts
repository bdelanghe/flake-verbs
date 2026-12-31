/**
 * Telling a load-bearing module import from a no-op one.
 *
 * When an input's only use is `imports = [ "${input}/path/to/module" ]`, the
 * reference scan can't say whether that module does anything. A Home Manager
 * module typically declares `options.programs.<name>.enable` defaulting to
 * false and gates all its config behind it — so importing it while never
 * setting `enable` contributes exactly nothing, and the input is dead weight
 * that still has to be fetched on every evaluation.
 *
 * The check: resolve the input to its store path, read the imported module,
 * recover the option namespace it declares, look for anything in the consuming
 * repo that sets that namespace, and check that the module waits for it. Every step degrades to "don't know"
 * rather than guessing, because a false "unused" is the expensive mistake.
 */
import { readFile } from "node:fs/promises";
import { scanConsumers } from "./consumers.ts";

/** Store paths of the flake's inputs, via `nix flake archive --json`. */
export async function inputStorePaths(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    const proc = Bun.spawn(["nix", "flake", "archive", "--json", "--no-write-lock-file", root], {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env },
    });
    const [text, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    if (code !== 0) return out;
    const parsed = JSON.parse(text) as { inputs?: Record<string, { path?: string }> };
    for (const [name, node] of Object.entries(parsed.inputs ?? {})) {
      if (node?.path) out.set(name, node.path);
    }
  } catch {
    // nix absent, offline, or output shape changed — the caller falls back.
  }
  return out;
}

/** Every `"${input}/sub/path"` fragment on a module-import line. */
export function importedSubpaths(name: string, text: string): string[] {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [...text.matchAll(new RegExp(`"\\$\\{${esc}\\}/([^"]+)"`, "g"))].map((m) => m[1]);
}

/** Nix source with comments removed and every string, of both kinds, as `""`. */
function bareCode(src: string): string {
  let i = 0;
  const skipString = (end: '"' | "''") => {
    while (i < src.length) {
      if (end === '"' && src[i] === "\\") i += 2;
      else if (end === "''" && src.startsWith("''\\", i)) i += 4;
      else if (end === "''" && (src.startsWith("'''", i) || src.startsWith("''$", i))) i += 3;
      else if (src.startsWith(end, i)) {
        i += end.length;
        return;
      } else if (src.startsWith("$${", i)) i += 3;
      else if (src.startsWith("${", i)) {
        i += 2;
        code(true);
      } else i++;
    }
  };
  /** From `i` to the end, or to the `}` that closes an interpolation. */
  const code = (interpolation: boolean): string => {
    let out = "";
    let depth = 0;
    while (i < src.length) {
      const c = src[i];
      if (c === "#") {
        while (i < src.length && src[i] !== "\n") i++;
      } else if (src.startsWith("/*", i)) {
        const end = src.indexOf("*/", i + 2);
        i = end < 0 ? src.length : end + 2;
      } else if (c === '"' || (src.startsWith("''", i) && !/[\w']/.test(src[i - 1] ?? ""))) {
        const quote = c === '"' ? '"' : "''";
        i += quote.length;
        skipString(quote);
        out += '""';
      } else {
        i++;
        if (interpolation && c === "}" && depth === 0) return out;
        if (c === "{") depth++;
        else if (c === "}") depth--;
        out += c;
      }
    }
    return out;
  };
  return code(false);
}

/** Where the bracket opened at `from` closes, or -1. */
function closing(text: string, from: number): number {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    if ("([{".includes(text[i])) depth++;
    else if (")]}".includes(text[i]) && --depth === 0) return i;
  }
  return -1;
}

/** What is inside `text` when all of it is one group opened by `open`. */
function inside(text: string, open: "{" | "("): string | undefined {
  return text[0] === open && closing(text, 0) === text.length - 1 ? text.slice(1, -1) : undefined;
}

/**
 * The bindings of an attribute set, nested sets flattened to dotted paths.
 * `undefined` when anything in it is more than a plain `path = value;`.
 */
function bindings(body: string, prefix = ""): Map<string, string> | undefined {
  const out = new Map<string, string>();
  let rest = body.trim();
  while (rest) {
    let end = 0;
    while (end < rest.length && rest[end] !== ";") {
      if ("([{".includes(rest[end])) end = closing(rest, end);
      if (end < 0) return undefined;
      end++;
    }
    const m = rest.slice(0, end).match(/^([\w'-]+(?:\.[\w'-]+)*)\s*=\s*([^]*\S)\s*$/);
    if (!m || end === rest.length) return undefined;
    const path = prefix + m[1];
    const set = inside(m[2], "{");
    if (set === undefined) out.set(path, m[2]);
    else {
      const nested = bindings(set, `${path}.`);
      if (!nested) return undefined;
      for (const [k, v] of nested) out.set(k, v);
    }
    rest = rest.slice(end + 1).trim();
  }
  return out;
}

/**
 * Does this module do nothing until `<namespace>.enable` is set?
 *
 * True only for the plain shape: nothing beside `options` and `config`, an
 * `enable` that is off by default, and a `config` that is one `mkIf` on it. Any
 * other shape, `imports` included, may act by itself, or cannot be told.
 */
export function waitsForEnable(src: string, namespace: string): boolean {
  const text = bareCode(src).replace(/\bwith\s+[\w.]+\s*;/g, " ").trim();

  // The module's own set is the last thing in the file.
  let start = -1;
  for (let i = 0; i < text.length; i++) {
    if (!"([{".includes(text[i])) continue;
    const end = closing(text, i);
    if (end === text.length - 1) {
      start = i;
      break;
    }
    if (end < 0) return false;
    i = end;
  }
  if (start < 0 || text[start] !== "{") return false;
  if (!/(^|:|\sin)$/.test(text.slice(0, start).trimEnd())) return false;
  const module = bindings(text.slice(start + 1, -1));
  if (!module) return false;
  if ([...module.keys()].some((k) => k !== "config" && !k.startsWith("options."))) return false;

  const enable = module.get(`options.${namespace}.enable`) ?? "";
  const label = enable.match(/^(?:lib\.)?mkEnableOption\s*([^]+)$/)?.[1];
  const option = inside(enable.match(/^(?:lib\.)?mkOption\s*([^]+)$/)?.[1] ?? "", "{");
  const offByDefault =
    label !== undefined
      ? label === '""' || inside(label, "(") !== undefined
      : option !== undefined && bindings(option)?.get("default") === "false";
  if (!offByDefault) return false;

  const config = module.get("config");
  if (config === undefined) return true;
  const guarded = config.match(/^(?:lib\.)?mkIf\s*([^]+)$/)?.[1];
  if (!guarded) return false;
  const condEnd = guarded[0] === "(" ? closing(guarded, 0) + 1 : guarded.search(/[^\w.'-]/);
  if (condEnd <= 0) return false;
  const body = guarded.slice(condEnd).trim();
  if (inside(body, "{") === undefined && inside(body, "(") === undefined) return false;

  const cond = guarded.slice(0, condEnd);
  const needs = (inside(cond, "(") ?? cond).trim();
  if (/\|\||->/.test(needs)) return false;
  const first = needs.split("&&")[0].trim();
  const cfg = [...text.matchAll(/\bcfg\s*=([^;]*);/g)].map((m) => m[1].trim());
  return (
    first === `config.${namespace}.enable` ||
    (first === "cfg.enable" && cfg.length === 1 && cfg[0] === `config.${namespace}`)
  );
}

/**
 * The option namespace a module declares, e.g. `programs.devcontainers-cli`,
 * and whether the module does nothing until that is enabled.
 */
export async function declaredModule(
  storePath: string,
  subpath: string,
): Promise<{ namespace: string; waits: boolean } | undefined> {
  const candidates = subpath.endsWith(".nix")
    ? [`${storePath}/${subpath}`]
    : [`${storePath}/${subpath}/default.nix`, `${storePath}/${subpath}.nix`];

  for (const file of candidates) {
    let src: string;
    try {
      src = await readFile(file, "utf8");
    } catch {
      continue;
    }
    // `cfg = config.programs.foo` is the near-universal idiom and the most
    // reliable signal; the `options.` form is the fallback.
    const viaCfg = src.match(/\bcfg\s*=\s*config\.([\w.-]+)/);
    const viaOptions = src.match(/\boptions\.([\w.-]+)\s*=/);
    const namespace = viaCfg?.[1] ?? viaOptions?.[1];
    if (namespace) return { namespace, waits: waitsForEnable(src, namespace) };
  }
  return undefined;
}

/**
 * Does anything in the repo reference this option namespace?
 *
 * flake.nix counts — inline Home Manager / NixOS config there is as much a
 * setting as a module file. What doesn't count is a `"${leaf}/…"` import line,
 * which only matters when the input happens to share the namespace's leaf name.
 */
export async function namespaceIsSet(root: string, namespace: string): Promise<boolean> {
  const leaf = namespace.split(".").pop()!;
  const { consumers } = await scanConsumers(root, [leaf]);
  return (consumers.get(leaf) ?? []).some(
    (c) => c.file !== "flake.nix" || !c.text.includes(`\${${leaf}}`),
  );
}

/**
 * What the module-import lines of one input bring in, over ALL of them: the
 * namespaces declared, those set in this repo, whether every import could be
 * read, and whether each module read does nothing until it is enabled. Only
 * when both hold, and none is set, is the input unused.
 */
export async function importedModules(
  root: string,
  storePath: string,
  name: string,
  importLines: string[],
): Promise<{ declared: string[]; set: string[]; allRead: boolean; allWait: boolean }> {
  const declared = new Set<string>();
  let allRead = true;
  let allWait = true;
  for (const line of importLines) {
    const subpaths = importedSubpaths(name, line);
    if (subpaths.length === 0) allRead = false;
    for (const sub of subpaths) {
      const module = await declaredModule(storePath, sub);
      if (module) {
        declared.add(module.namespace);
        allWait &&= module.waits;
      } else allRead = false;
    }
  }
  const set: string[] = [];
  for (const namespace of declared) if (await namespaceIsSet(root, namespace)) set.push(namespace);
  return { declared: [...declared], set, allRead, allWait };
}
