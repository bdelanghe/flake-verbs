import { z } from "zod";
import { defineVerb } from "@bounded-systems/verbspec";
import { InputDrift, SCHEMA_VERSION, versioned } from "../nouns.ts";
import { readDirectInputs } from "../lock.ts";

const Output = versioned({
  root: z.string(),
  inputs: z.array(InputDrift),
  summary: z.object({
    total: z.number(),
    current: z.number(),
    behind: z.number(),
    orphaned: z.number(),
    unportable: z.number(),
    unknown: z.number(),
  }),
});

/**
 * Talk to GitHub through `gh`, not fetch.
 *
 * `gh` already holds the credential, so private inputs resolve without this
 * verb ever handling a token — nothing to pass in, nothing to leak into a
 * process listing or an MCP transcript.
 */
async function ghJson<T>(args: string[]): Promise<T | null> {
  const r = await ghCall<T>(args);
  return r.ok ? r.data : null;
}

/** Like ghJson, but a failure keeps the HTTP status `gh` reported, if any. */
async function ghCall<T>(
  args: string[],
): Promise<{ ok: true; data: T } | { ok: false; status?: number }> {
  try {
    const proc = Bun.spawn(["gh", "api", ...args], { stdout: "pipe", stderr: "pipe" });
    const [text, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (code !== 0) {
      const m = err.match(/\(HTTP (\d{3})\)/);
      return { ok: false, status: m ? Number(m[1]) : undefined };
    }
    return { ok: true, data: JSON.parse(text) as T };
  } catch {
    return { ok: false };
  }
}

/**
 * A GitHub input that should have been checked and was not: `gh` missing or not
 * signed in, no access, a server error. An input that flake.lock does not
 * resolve counts too, since it may be one. Other types are never checked, so
 * their `unknown` is no failure.
 */
const isUnchecked = (i: InputDrift) =>
  i.status === "unknown" && (i.locked.type === "github" || i.locked.source === "unresolved");

export const inputDrift = defineVerb({
  id: "input-drift",
  summary: "How far each locked input has drifted from its upstream, and which are unrecoverable",
  actor: "observer",
  positionals: ["root"],
  input: z.object({
    root: z.string().default("."),
    /** Report only the inputs that need action. */
    problemsOnly: z.boolean().default(false),
  }),
  output: Output,

  run: async ({ root, problemsOnly }) => {
    const locked = await readDirectInputs(root);
    const results: z.infer<typeof InputDrift>[] = [];

    for (const [name, ref] of locked) {
      // A path input is not a drift question — it cannot be fetched from
      // anywhere else at all, so no other machine can evaluate this flake.
      if (ref.type === "path") {
        results.push({
          name,
          status: "unportable",
          locked: ref,
          detail: `local path only (${ref.source.replace(/^path:/, "")}) — no other machine can evaluate this`,
        });
        continue;
      }

      if (ref.type !== "github" || !ref.owner || !ref.repo || !ref.rev) {
        results.push({
          name,
          status: "unknown",
          locked: ref,
          detail:
            ref.source === "unresolved"
              ? "flake.lock does not say what this resolved to — not checked"
              : `${ref.type} input — not checked`,
        });
        continue;
      }

      const slug = `${ref.owner}/${ref.repo}`;
      const meta = await ghJson<{ default_branch: string }>([`repos/${slug}`]);
      if (!meta) {
        results.push({
          name,
          status: "unknown",
          locked: ref,
          detail: `could not reach ${slug} (private, renamed, or gh not authenticated)`,
        });
        continue;
      }

      // Compare against what the input follows. A lock on `nixos-24.05` holds
      // backports the default branch never gets; measured against the default
      // branch, every release-branch input reads as orphaned.
      type Head = { sha: string; commit: { committer: { date: string } } };
      let branch = ref.ref ?? meta.default_branch;
      let headRes = await ghCall<Head>([`repos/${slug}/commits/${branch}`]);
      // The followed ref can be gone (a branch merged and deleted). Comparing
      // against a ref that does not exist is a 404 too, which would read as
      // "rev unknown to the repo". Measure against the default branch instead,
      // and say so.
      let refNote = "";
      if (
        !headRes.ok &&
        (headRes.status === 404 || headRes.status === 422) &&
        branch !== meta.default_branch
      ) {
        refNote = ` (followed ref ${branch} not found in ${slug}; measured against ${meta.default_branch})`;
        branch = meta.default_branch;
        headRes = await ghCall<Head>([`repos/${slug}/commits/${branch}`]);
      }
      const head = headRes.ok ? headRes.data : null;
      const upstreamRev = head?.sha;
      const upstreamDate = head?.commit?.committer?.date?.slice(0, 10);

      if (upstreamRev && upstreamRev === ref.rev) {
        results.push({
          name,
          status: "current",
          locked: ref,
          upstream_rev: upstreamRev,
          upstream_date: upstreamDate,
          detail: `at ${branch} head${refNote}`,
        });
        continue;
      }

      // `compare/<locked>...<branch>` separates the two ways a lock can differ:
      // commits the branch has that the lock doesn't (ordinary staleness), and
      // commits the *lock* has that the branch doesn't. An answer at all means
      // GitHub has the revision; one that was never pushed is a 404.
      const res = await ghCall<{ ahead_by: number; behind_by: number }>([
        `repos/${slug}/compare/${ref.rev}...${branch}`,
      ]);

      // Only "no such commit" (404/422) says the rev is unknown upstream. A
      // 5xx, rate limit or dropped connection says nothing about the rev, and
      // reporting it as LOST would be a false data-loss alarm.
      if (!res.ok && res.status !== 404 && res.status !== 422) {
        results.push({
          name,
          status: "unknown",
          locked: ref,
          upstream_rev: upstreamRev,
          upstream_date: upstreamDate,
          detail: `could not compare against ${slug} (${res.status ? `HTTP ${res.status}` : "gh failed"}) — try again${refNote}`,
        });
        continue;
      }

      if (!res.ok) {
        results.push({
          name,
          status: "orphaned",
          locked: ref,
          upstream_rev: upstreamRev,
          upstream_date: upstreamDate,
          detail: `locked rev ${ref.rev.slice(0, 7)} is unknown to ${slug} — it exists only in a local checkout${refNote}`,
        });
        continue;
      }

      const cmp = res.data;
      if (cmp.behind_by > 0) {
        results.push({
          name,
          status: "orphaned",
          locked: ref,
          upstream_rev: upstreamRev,
          upstream_date: upstreamDate,
          detail: `locked rev carries ${cmp.behind_by} commit(s) not on ${branch} — GitHub has the commit, but not on that branch${refNote}`,
        });
        continue;
      }

      results.push({
        name,
        status: cmp.ahead_by > 0 ? "behind" : "current",
        locked: ref,
        upstream_rev: upstreamRev,
        upstream_date: upstreamDate,
        detail:
          (cmp.ahead_by > 0
            ? `${cmp.ahead_by} commit(s) behind ${branch} (locked ${ref.last_modified_iso ?? "?"}, head ${upstreamDate ?? "?"})`
            : `at ${branch} head`) + refNote,
      });
    }

    const count = (s: string) => results.filter((r) => r.status === s).length;
    return {
      schema_version: SCHEMA_VERSION,
      root,
      inputs: problemsOnly ? results.filter((r) => r.status !== "current") : results,
      summary: {
        total: results.length,
        current: count("current"),
        behind: count("behind"),
        orphaned: count("orphaned"),
        unportable: count("unportable"),
        unknown: count("unknown"),
      },
    };
  },

  /**
   * Orphaned and unportable are the two that cost you a machine rebuild. A
   * GitHub input that got no answer may be either, so it does not pass.
   */
  exitCode: (o) =>
    o.summary.orphaned > 0 || o.summary.unportable > 0 || o.inputs.some(isUnchecked) ? 1 : 0,

  warnings: (o) =>
    o.inputs
      .filter((i) => i.status === "orphaned" || isUnchecked(i))
      .map((i) => `${i.name}: ${i.detail}`),

  render: (o) => {
    if (o.inputs.length === 0) return "every input is at its upstream head";
    const mark: Record<string, string> = {
      current: "ok  ",
      behind: "old ",
      orphaned: "LOST",
      unportable: "LOCAL",
      unknown: "??  ",
    };
    const width = Math.max(...o.inputs.map((i) => i.name.length));
    const lines = o.inputs.map(
      (i) => `${(mark[i.status] ?? "??").padEnd(6)}${i.name.padEnd(width)}  ${i.detail}`,
    );
    const s = o.summary;
    return [
      ...lines,
      "",
      `${s.total} inputs — ${s.current} current, ${s.behind} behind, ${s.orphaned} orphaned, ${s.unportable} unportable, ${s.unknown} unknown`,
    ].join("\n");
  },
});
