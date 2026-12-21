import { basename, resolve } from 'node:path';
import { prOfMessage } from '../core/refs.js';
import type { Commit, Deploy, PullRequest, Repo } from '../core/types.js';
import { run } from '../exec.js';

export interface GitOptions {
  /** environments of the board, to look for branches and tags named after them */
  envs: string[];
  /** env → branch that holds what's deployed there, when the name isn't obvious */
  branches?: Record<string, string>;
  /** env → tag pattern; a tag is a deploy of the commit it points to */
  tags?: Record<string, string>;
  /** how far back to read main */
  limit?: number;
}

export interface GitFacts {
  repo: Repo;
  deploys: Deploy[];
  pulls: PullRequest[];
  /** owner and name when origin is on GitHub */
  github?: { owner: string; name: string };
  warnings: string[];
}

// the usual names; staging is often "develop" too, but there it usually means "not released yet", not a server
const BRANCH_NAMES: Record<string, string[]> = {
  staging: ['staging', 'stage', 'stg'],
  production: ['production', 'prod', 'release', 'live'],
};
const US = '\x1f';
const RS = '\x1e';

async function git(cwd: string, ...args: string[]): Promise<string | undefined> {
  const r = await run('git', args, { cwd, timeout: 60_000 });
  return r.code === 0 ? r.stdout : undefined;
}

export function parseRemote(url: string): { owner: string; name: string } | undefined {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? { owner: m[1], name: m[2] } : undefined;
}

async function firstRef(cwd: string, names: string[]): Promise<string | undefined> {
  // what was pushed is what got deployed, so origin wins over a local branch that may be behind or ahead
  for (const n of names)
    for (const ref of [`refs/remotes/origin/${n}`, `refs/heads/${n}`]) if (await git(cwd, 'rev-parse', '--verify', '-q', ref)) return ref;
  return undefined;
}

async function mainRef(cwd: string): Promise<string | undefined> {
  const head = (await git(cwd, 'symbolic-ref', '-q', 'refs/remotes/origin/HEAD'))?.trim();
  if (head) return head;
  return firstRef(cwd, ['main', 'master', 'trunk']);
}

/**
 * Main, the branches and tags that say what's deployed, and the pull requests merge commits remember.
 * Enough for a board with no token at all.
 */
export async function gitFacts(dir: string, opts: GitOptions): Promise<GitFacts | undefined> {
  const cwd = resolve(dir);
  const top = (await git(cwd, 'rev-parse', '--show-toplevel'))?.trim();
  if (!top) return undefined;
  const warnings: string[] = [];
  const github = parseRemote((await git(top, 'remote', 'get-url', 'origin')) ?? '');
  const name = github ? `${github.owner}/${github.name}` : basename(top);
  const main = await mainRef(top);
  if (!main) {
    warnings.push(`${name}: no main or master branch`);
    return { repo: { name, main: [] }, deploys: [], pulls: [], github, warnings };
  }

  const log = (await git(top, 'log', '--first-parent', `-n${opts.limit ?? 2000}`, `--format=%H${US}%cI${US}%an${US}%B${RS}`, main)) ?? '';
  const commits: Commit[] = log
    .split(RS)
    .map((r) => r.replace(/^\s+/, ''))
    .filter(Boolean)
    .map((r) => {
      const [sha, at, author, message] = r.split(US);
      return { repo: name, sha, at, author, message: message.trim() };
    })
    .reverse();

  // where each commit became part of main: itself if it's on the first-parent line, else the merge that brought it in.
  // A deploy of a release branch is live from the moment that branch landed.
  const landed = new Map<string, number>();
  const parents = new Map<string, string[]>();
  const all = (await git(top, 'rev-list', '--parents', `-n${(opts.limit ?? 2000) * 8}`, main)) ?? '';
  for (const line of all.split('\n')) {
    const [sha, ...ps] = line.trim().split(' ');
    if (sha) parents.set(sha, ps);
  }
  commits.forEach((c, i) => {
    landed.set(c.sha, i);
    const stack = (parents.get(c.sha) ?? []).slice(1);
    while (stack.length) {
      const x = stack.pop()!;
      if (landed.has(x) || !parents.has(x)) continue;
      landed.set(x, i);
      stack.push(...parents.get(x)!);
    }
  });

  // a deploy branch usually gets main merged into it, so its tip isn't on main: what it carries is the merge base
  const baseCache = new Map<string, string | undefined>();
  const onMainOf = async (sha: string) => {
    const at = landed.get(sha);
    if (at !== undefined) return commits[at].sha;
    if (!baseCache.has(sha)) {
      const base = (await git(top, 'merge-base', sha, main))?.trim();
      const i = base ? landed.get(base) : undefined;
      baseCache.set(sha, i === undefined ? undefined : commits[i].sha);
    }
    return baseCache.get(sha);
  };

  const deploys: Deploy[] = [];
  for (const env of opts.envs) {
    const branch = opts.branches?.[env] ? await firstRef(top, [opts.branches[env]]) : await firstRef(top, BRANCH_NAMES[env] ?? [env]);
    if (branch) {
      // every commit on the deploy branch is a moment something was deployed
      const hist = (await git(top, 'log', '--first-parent', '-n200', `--format=%H${US}%cI`, branch)) ?? '';
      for (const line of hist.trim().split('\n').filter(Boolean)) {
        const [sha, at] = line.split(US);
        const base = await onMainOf(sha);
        if (base) deploys.push({ repo: name, env, sha: base, at });
      }
      continue;
    }
    // deploy scripts often leave a tag per deploy: deploy/stage/20261221-0621, prod/2026-12-16, v1.4.0
    const names = BRANCH_NAMES[env] ?? [env];
    const patterns = opts.tags?.[env]
      ? [opts.tags[env]]
      : [
          ...names.flatMap((n) => [`deploy/${n}/*`, `deploy-${n}-*`, `${n}/*`]),
          ...(env === opts.envs[opts.envs.length - 1] ? ['v[0-9]*'] : []),
        ];
    const format = `--format=%(objectname)${US}%(*objectname)${US}%(creatordate:iso-strict)`;
    const tags = (await git(top, 'for-each-ref', format, ...patterns.map((p) => `refs/tags/${p}`))) ?? '';
    for (const line of tags.trim().split('\n').filter(Boolean)) {
      const [obj, peeled, at] = line.split(US);
      const base = await onMainOf(peeled || obj);
      if (base) deploys.push({ repo: name, env, sha: base, at });
    }
  }

  // without GitHub, merge commits are all we know about pull requests, and they keep the branch name
  const pulls: PullRequest[] = [];
  for (const c of commits) {
    const n = prOfMessage(c.message);
    if (n === undefined) continue;
    const merge = /^Merge pull request #\d+ from (\S+)\s*\n*([^]*)/.exec(c.message);
    const branch = merge ? merge[1].replace(/^[^/]+\//, '') : '';
    const title = merge ? merge[2].split('\n')[0] || branch : c.message.split('\n')[0].replace(/\s*\(#\d+\)\s*$/, '');
    // no author: the merge commit is signed by whoever pressed the button, and git has names, not logins
    pulls.push({ repo: name, number: n, title, branch, openedAt: c.at, mergedAt: c.at, mergeSha: c.sha });
  }

  return { repo: { name, main: commits }, deploys, pulls, github, warnings };
}
