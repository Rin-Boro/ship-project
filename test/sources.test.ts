import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { board, presets, type Config } from '../src/core/index.js';
import { gitFacts, parseRemote } from '../src/sources/git.js';
import { boardEnv, commandsIn, dependsIn, githubFacts } from '../src/sources/github.js';
import { collect } from '../src/sources/index.js';

let dir: string;
let n = 0;
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Ann', '-c', 'user.email=ann@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, GIT_COMMITTER_DATE: `2026-12-0${1 + n} 10:00:00 +0000`, GIT_AUTHOR_DATE: `2026-12-0${1 + n} 10:00:00 +0000` },
  });
const commit = (msg: string) => {
  writeFileSync(join(dir, `f${n++}.txt`), msg);
  git('add', '-A');
  git('commit', '-q', '-m', msg);
};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ship-git-'));
  git('init', '-q', '-b', 'main');
  commit('Initial');
  git('tag', 'v0.1.0');
  // a PR merged the GitHub way, and one squashed
  git('checkout', '-q', '-b', '45-login');
  commit('Login form');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '45-login', '-m', 'Merge pull request #10 from ann/45-login\n\nAdd login');
  commit('Billing #73 (#11)');
  // staging gets main merged in, so its tip is a merge commit that isn't on main
  git('checkout', '-q', '-b', 'staging', 'v0.1.0');
  commit('Staging config');
  git('merge', '-q', '--no-ff', 'main', '-m', 'Deploy');
  git('checkout', '-q', 'main');
  commit('Profile #80');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('git', () => {
  it('reads main, deploys from branches and tags, and PRs from merge messages', async () => {
    const g = (await gitFacts(dir, { envs: ['staging', 'production'] }))!;
    expect(g.repo.main.map((c) => c.message.split('\n')[0])).toEqual([
      'Initial',
      'Merge pull request #10 from ann/45-login',
      'Billing #73 (#11)',
      'Profile #80',
    ]);
    const sha = (i: number) => g.repo.main[i].sha;
    expect(g.deploys).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ env: 'staging', sha: sha(2) }),
        expect.objectContaining({ env: 'production', sha: sha(0) }),
      ]),
    );
    expect(g.pulls.map((p) => [p.number, p.branch, p.title])).toEqual([
      [10, '45-login', 'Add login'],
      [11, '', 'Billing #73'],
    ]);

    const b = board({ repos: [g.repo], pulls: g.pulls, deploys: g.deploys }, presets.solo as Config, { now: Date.parse('2026-12-09') });
    const col = (id: string) => b.tasks.find((t) => t.id === id)?.column;
    const name = g.repo.name;
    expect(col(`${name}#45`)).toBe('staging');
    expect(col(`${name}#73`)).toBe('staging');
    expect(col(`${name}#80`)).toBe('merged');
    expect(b.releases[0].upTo).toBe(sha(2));
    expect(b.releases[0].blocked).toMatchObject({ task: `${name}#80`, reason: 'merged' });
  });

  it('reads deploy tags, and a release branch is live from where it landed on main', async () => {
    const saved = dir;
    dir = mkdtempSync(join(tmpdir(), 'ship-rel-'));
    n = 0;
    try {
      git('init', '-q', '-b', 'main');
      commit('Initial');
      git('tag', 'deploy/stage/20261201-1000');
      commit('Search #5');
      // released from a branch, tagged there, merged back afterwards
      git('checkout', '-q', '-b', 'release/r1');
      commit('Release notes');
      git('tag', 'deploy/prod/20261204-1000');
      git('checkout', '-q', 'main');
      commit('Filters #6');
      git('merge', '-q', '--no-ff', 'release/r1', '-m', 'Merge pull request #7 from acme/release/r1');
      const g = (await gitFacts(dir, { envs: ['staging', 'production'] }))!;
      const sha = (i: number) => g.repo.main[i].sha;
      expect(g.deploys).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ env: 'staging', sha: sha(0) }),
          expect.objectContaining({ env: 'production', sha: sha(3) }),
        ]),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
      dir = saved;
    }
  });

  it('knows a GitHub remote', () => {
    expect(parseRemote('git@github.com:acme/web.git')).toEqual({ owner: 'acme', name: 'web' });
    expect(parseRemote('https://github.com/acme/web')).toEqual({ owner: 'acme', name: 'web' });
    expect(parseRemote('https://gitlab.com/acme/web.git')).toBeUndefined();
  });

  it('works without a token and says so only when GitHub is there', async () => {
    const got = await collect([dir], presets.solo as never, { offline: true });
    expect(got.sources[0]).toMatch(/: git$/);
    expect(got.warnings).toEqual([]);
  });
});

describe('github', () => {
  it('reads commands, dependencies and environments', () => {
    expect(commandsIn('/ok')).toEqual([{ kind: 'approved' }]);
    expect(commandsIn('Посмотрела.\n/вернуть кнопка не работает')).toEqual([{ kind: 'returned', note: 'кнопка не работает' }]);
    expect(commandsIn('/проверил')).toEqual([{ kind: 'checked' }]);
    expect(commandsIn('looks ok to me')).toEqual([]);
    expect(dependsIn('Depends on #73 and acme/api#5', 'acme/web')).toEqual(['acme/web#73', 'acme/api#5']);
    const envs = ['staging', 'production'];
    expect(boardEnv('Production', envs)).toBe('production');
    expect(boardEnv('Preview', envs)).toBeUndefined();
    expect(boardEnv('uat', envs)).toBe('staging');
    expect(boardEnv('eu-1', envs, { 'eu-1': 'production' })).toBe('production');
  });

  it('turns one GraphQL answer into facts', async () => {
    const calls: any[] = [];
    const answer = {
      repository: {
        defaultBranchRef: { name: 'main' },
        pullRequests: {
          nodes: [
            {
              number: 10,
              title: 'Add login',
              body: '',
              headRefName: 'login',
              baseRefName: 'main',
              createdAt: '2026-12-02T10:00:00Z',
              mergedAt: '2026-12-03T10:00:00Z',
              closedAt: '2026-12-03T10:00:00Z',
              author: { login: 'ann' },
              mergeCommit: { oid: 'a1' },
              closingIssuesReferences: { nodes: [{ number: 45, repository: { nameWithOwner: 'acme/web' } }] },
              comments: { nodes: [{ author: { login: 'ann' }, createdAt: '2026-12-04T10:00:00Z', body: '/checked' }] },
            },
            {
              number: 11,
              title: 'Into dev',
              body: '',
              headRefName: 'x',
              baseRefName: 'dev',
              createdAt: '2026-12-02T10:00:00Z',
              closingIssuesReferences: { nodes: [] },
              comments: { nodes: [] },
            },
          ],
        },
        issues: {
          nodes: [
            {
              number: 45,
              title: 'Login',
              body: 'Зависит от #73',
              closedAt: null,
              assignees: { nodes: [{ login: 'ann' }] },
              blockedBy: { nodes: [{ number: 5, repository: { nameWithOwner: 'acme/api' } }] },
              comments: { nodes: [{ author: { login: 'tess' }, createdAt: '2026-12-05T10:00:00Z', body: '/return button does nothing' }] },
            },
          ],
        },
        deployments: {
          nodes: [
            {
              environment: 'Production',
              commitOid: 'a0',
              createdAt: '2026-12-01T12:00:00Z',
              latestStatus: { state: 'INACTIVE', createdAt: '2026-12-06T12:00:00Z' },
            },
            {
              environment: 'Preview',
              commitOid: 'zz',
              createdAt: '2026-12-02T12:00:00Z',
              latestStatus: { state: 'SUCCESS', createdAt: '2026-12-02T12:01:00Z' },
            },
            {
              environment: 'staging',
              commitOid: 'a1',
              createdAt: '2026-12-03T12:00:00Z',
              latestStatus: { state: 'SUCCESS', createdAt: '2026-12-03T12:02:00Z' },
            },
            {
              environment: 'staging',
              commitOid: 'a2',
              createdAt: '2026-12-04T12:00:00Z',
              latestStatus: { state: 'FAILURE', createdAt: '2026-12-04T12:02:00Z' },
            },
            {
              environment: 'docs',
              commitOid: 'a2',
              createdAt: '2026-12-04T12:00:00Z',
              latestStatus: { state: 'SUCCESS', createdAt: '2026-12-04T12:02:00Z' },
            },
          ],
        },
      },
    };
    const fake = (async (_url: string, init: { body: string }) => {
      const vars = JSON.parse(init.body).variables;
      calls.push(vars);
      // first call pretends this GitHub has no issue dependencies
      const body = vars.deps ? { errors: [{ message: "Field 'blockedBy' doesn't exist on type 'Issue'" }] } : { data: answer };
      return { ok: true, status: 200, json: async () => body };
    }) as unknown as typeof fetch;

    const h = await githubFacts('acme', 'web', { token: 't', envs: ['staging', 'production'], fetch: fake });
    expect(calls.map((c) => c.deps)).toEqual([true, false]);
    expect(h.pulls.map((p) => [p.number, p.tasks])).toEqual([[10, ['acme/web#45']]]);
    expect(h.tasks[0]).toMatchObject({ id: 'acme/web#45', assignee: 'ann' });
    expect(h.tasks[0].dependsOn).toEqual(expect.arrayContaining(['acme/web#73', 'acme/api#5']));
    expect(h.signals).toEqual([
      { task: 'acme/web#45', kind: 'checked', at: '2026-12-04T10:00:00Z', by: 'ann' },
      { task: 'acme/web#45', kind: 'returned', at: '2026-12-05T10:00:00Z', by: 'tess', note: 'button does nothing' },
    ]);
    expect(h.deploys).toEqual([
      { repo: 'acme/web', env: 'production', sha: 'a0', at: '2026-12-01T12:00:00Z' },
      { repo: 'acme/web', env: 'staging', sha: 'a1', at: '2026-12-03T12:02:00Z' },
    ]);
    expect(h.warnings[0]).toMatch(/docs/);
  });
});
