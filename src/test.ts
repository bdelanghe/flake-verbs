#!/usr/bin/env bun
/**
 * Fixture test for the verbs, offline and deterministic:
 *  - `inputs --no-deep` on fixtures/testflake must call `used` referenced,
 *    `dead` unused, and never crash on the path: input.
 *  - `input-drift` must flag `local` as unportable. The two github inputs hit
 *    the network via gh, so their statuses are NOT asserted — only that they
 *    are not misclassified as unportable.
 */
import { inputs } from "./verbs/inputs.ts";
import { inputDrift } from "./verbs/input-drift.ts";
import { importedModules, namespaceIsSet } from "./deep.ts";

import { readDirectInputs } from "./lock.ts";

const ROOT = new URL("../fixtures/testflake", import.meta.url).pathname;
let fails = 0;
const expect = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`  ${ok ? "✓" : "✗ FAIL"}  ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  if (!ok) fails++;
};

const inv = await inputs.run({ root: ROOT, unusedOnly: false, deep: false });
const verdictOf = (n: string) => inv.inputs.find((i) => i.name === n)?.verdict;
expect("used is referenced", verdictOf("used"), "referenced");
expect("dead is unused", verdictOf("dead"), "unused");

// `outputs = inputs@{ … }:` names inputs just like `outputs = { … }:` does,
// including when the param list continues onto the next line.
const AT = new URL("../fixtures/atpattern", import.meta.url).pathname;
const at = await inputs.run({ root: AT, unusedOnly: false, deep: false });
const atVerdict = (n: string) => at.inputs.find((i) => i.name === n)?.verdict;
expect("at-pattern: used is referenced", atVerdict("used"), "referenced");
expect("at-pattern: dead is unused", atVerdict("dead"), "unused");
expect("at-pattern: alsodead is unused", atVerdict("alsodead"), "unused");

// --deep: an option namespace set inside flake.nix itself is set. Ignoring
// flake.nix turned a load-bearing module import into a false `unused`.
const INFLAKE = new URL("../fixtures/deepinflake", import.meta.url).pathname;
expect("deep: option set in flake.nix counts", await namespaceIsSet(INFLAKE, "programs.devcontainers-cli"), true);
// …but the `"${dx}/…"` import line itself is not a setting of `programs.dx`.
expect("deep: import line is not a setting", await namespaceIsSet(INFLAKE, "programs.dx"), false);
// One input, several imported modules: every one is looked at, on one line or
// more, and one that cannot be read leaves the question open.
const TWO = new URL("../fixtures/twomodules", import.meta.url).pathname;
const TWOSTORE = new URL("../fixtures/twomodules-store", import.meta.url).pathname;
const modulesOf = (...lines: string[]) => importedModules(TWO, TWOSTORE, "dx", lines);
expect("deep: the second module's option is set", (await modulesOf('"${dx}/alpha.nix"', '"${dx}/beta.nix"')).set, ["programs.beta"]);
expect("deep: two modules on one line", (await modulesOf('"${dx}/alpha.nix" "${dx}/beta.nix"')).set, ["programs.beta"]);
expect("deep: none set, all read", await modulesOf('"${dx}/alpha.nix"'), { declared: ["programs.alpha"], set: [], allRead: true, allWait: true });
expect("deep: a module that cannot be read", (await modulesOf('"${dx}/alpha.nix"', '"${dx}/absent.nix"')).allRead, false);

// A follows path is input names walked from the root, not a node key:
// ["hm", "nixpkgs"] lands on hm's nixpkgs (node `nixpkgs_2`), not root's.
const FOLLOWS = new URL("../fixtures/follows", import.meta.url).pathname;
const followed = await readDirectInputs(FOLLOWS);
expect("follows: hmpkgs resolves via hm", followed.get("hmpkgs")?.rev, "3".repeat(40));
expect("follows: nixpkgs is root's own", followed.get("nixpkgs")?.rev, "1".repeat(40));

// An input that another input takes by `follows` is used, though only the
// declarations say so. A follows inside one input is no use of that input.
const FOLLOWED = new URL("../fixtures/followed", import.meta.url).pathname;
const byFollows = await inputs.run({ root: FOLLOWED, unusedOnly: false, deep: false });
const followedInput = (n: string) => byFollows.inputs.find((i) => i.name === n);
expect("followed: systems is referenced", followedInput("systems")?.verdict, "referenced");
expect("followed: the reason names the follower", followedInput("systems")?.reason, "followed by utils/systems");
expect("followed: alone is unused", followedInput("alone")?.verdict, "unused");
expect("followed: dead is unused", followedInput("dead")?.verdict, "unused");

// An input whose lock entry leads nowhere, or has no `locked` part, is
// reported as unknown, not left out.
const UNRESOLVED = new URL("../fixtures/unresolved", import.meta.url).pathname;
const unresolved = await inputDrift.run({ root: UNRESOLVED, problemsOnly: false });
expect("unresolved: both are reported", unresolved.inputs.map((i) => [i.name, i.status]), [["nowhere", "unknown"], ["nolock", "unknown"]]);
expect("unresolved: both are counted", [unresolved.summary.total, unresolved.summary.unknown], [2, 2]);

// Dotted declarations (`inputs.x.url = …`, `inputs.x.inputs.y.follows = …`)
// are declarations too — they must not count as uses.
const DOTTED = new URL("../fixtures/dotted", import.meta.url).pathname;
const dotted = await inputs.run({ root: DOTTED, unusedOnly: false, deep: false });
const dottedVerdict = (n: string) => dotted.inputs.find((i) => i.name === n)?.verdict;
expect("dotted: used is referenced", dottedVerdict("used"), "referenced");
expect("dotted: dead is unused", dottedVerdict("dead"), "unused");
expect("dotted: alsodead is unused", dottedVerdict("alsodead"), "unused");

// A line that only *uses* an input through `inputs.` (the body of
// `outputs = inputs:` starting on the next line) is not a declaration.
const BODYUSE = new URL("../fixtures/bodyuse", import.meta.url).pathname;
const bodyuse = await inputs.run({ root: BODYUSE, unusedOnly: false, deep: false });
const bodyuseVerdict = (n: string) => bodyuse.inputs.find((i) => i.name === n)?.verdict;
expect("body use: parts is referenced", bodyuseVerdict("parts"), "referenced");
expect("body use: dead is unused", bodyuseVerdict("dead"), "unused");

// `inputs."name"` is a use; the same name in an ordinary string is not.
const QUOTED = new URL("../fixtures/quotedname", import.meta.url).pathname;
const quoted = await inputs.run({ root: QUOTED, unusedOnly: false, deep: false });
const quotedVerdict = (n: string) => quoted.inputs.find((i) => i.name === n)?.verdict;
expect("quoted name: parts is referenced", quotedVerdict("parts"), "referenced");
expect("quoted name: dead is unused", quotedVerdict("dead"), "unused");

const drift = await inputDrift.run({ root: ROOT, problemsOnly: false });
const statusOf = (n: string) => drift.inputs.find((i) => i.name === n)?.status;
expect("local is unportable", statusOf("local"), "unportable");
expect("unportable count", drift.summary.unportable, 1);
// github inputs must not be called unportable, whatever the network said
expect("used not unportable", statusOf("used") === "unportable", false);

// A verb against a fixture's stand-in `gh` or `nix` (fixtures/<x>/bin), so the
// answers are fixed and the run stays offline. A child process, because
// Bun.spawn does not see PATH changes made at runtime.
async function runWithFakes(file: string, verb: string, input: { root: string }): Promise<unknown> {
  const { root } = input;
  const mod = new URL(file, import.meta.url).pathname;
  const code = `const { ${verb} } = await import(${JSON.stringify(mod)});
    console.log(JSON.stringify(await ${verb}.run(${JSON.stringify(input)})));`;
  const proc = Bun.spawn([process.execPath, "-e", code], {
    stdout: "pipe",
    env: { ...process.env, PATH: `${root}/bin:${process.env.PATH}` },
  });
  const [text] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return JSON.parse(text);
}
const driftWithFakeGh = async (root: string) =>
  (await runWithFakes("./verbs/input-drift.ts", "inputDrift", { root, problemsOnly: false } as { root: string })) as
    Awaited<ReturnType<typeof inputDrift.run>>;

// --deep: an option that nobody sets makes a module unused only when the module
// waits for it. One that acts anyway, is on by default, or imports another
// module stays open.
const ACTS = new URL("../fixtures/actsalone", import.meta.url).pathname;
const alone = (await runWithFakes("./verbs/inputs.ts", "inputs", { root: ACTS, unusedOnly: false, deep: true } as { root: string })) as
  Awaited<ReturnType<typeof inputs.run>>;
expect("deep: only the module that waits is unused", alone.inputs.map((i) => [i.name, i.verdict]), [
  ["acts", "module-import-only"],
  ["starts", "module-import-only"],
  ["pulls", "module-import-only"],
  ["waits", "unused"],
]);

// A lock that follows a release branch is compared against that branch, not
// the default one — release-branch backports are not "unpushed commits".
const rel = await driftWithFakeGh(new URL("../fixtures/release", import.meta.url).pathname);
expect("release branch: behind, not orphaned", rel.inputs[0]?.status, "behind");

// A followed ref that no longer exists upstream (a merged, deleted branch)
// says nothing about the locked rev: it is measured against the default
// branch instead, where this one sits 5 commits back.
const gone = await driftWithFakeGh(new URL("../fixtures/refgone", import.meta.url).pathname);
expect("followed ref gone: behind, not orphaned", gone.inputs[0]?.status, "behind");
expect("followed ref gone: the detail says so", gone.inputs[0]?.detail.includes("followed ref feature/x not found"), true);

// A failed compare is only evidence of an orphaned rev when GitHub says the
// rev doesn't exist (404). A server error or timeout is "unknown", not LOST.
const cf = await driftWithFakeGh(new URL("../fixtures/comparefail", import.meta.url).pathname);
const cfStatus = (n: string) => cf.inputs.find((i) => i.name === n)?.status;
expect("compare 5xx: unknown, not orphaned", cfStatus("flaky"), "unknown");
expect("compare 404: still orphaned", cfStatus("gone"), "orphaned");

// A compare that answers proves GitHub has the commit: the detail must not say
// that it was never pushed.
const other = await driftWithFakeGh(new URL("../fixtures/otherbranch", import.meta.url).pathname);
expect("on another branch: orphaned", other.inputs[0]?.status, "orphaned");
expect("on another branch: the detail says GitHub has it", other.inputs[0]?.detail.includes("2 commit(s) not on main — GitHub has the commit"), true);

// A `gh` that is not signed in checks nothing: that must not pass, and each
// GitHub input is named. A tarball is never checked, so it is no failure.
const asked = { root: "", problemsOnly: false };
const un = await driftWithFakeGh(new URL("../fixtures/unchecked", import.meta.url).pathname);
expect("unchecked: both are unknown", un.summary.unknown, 2);
expect("unchecked: exits non-zero", inputDrift.exitCode?.(un, asked), 1);
expect("unchecked: warns about the GitHub input only", inputDrift.warnings?.(un, asked).map((w) => w.split(":")[0]), ["lib"]);
const tarballOnly = { ...un, inputs: un.inputs.filter((i) => i.name === "archive") };
expect("unchecked: a tarball alone passes", inputDrift.exitCode?.(tarballOnly, asked), 0);
expect("unresolved: exits non-zero", inputDrift.exitCode?.(unresolved, asked), 1);
expect("behind still passes", inputDrift.exitCode?.(rel, asked), 0);

console.log(fails ? `\n${fails} FAILED` : "\nall verb fixtures pass");
process.exit(fails ? 1 : 0);
