import { describe, expect, it } from 'vitest';
import { board, columnLabel, columns, commitRefs, noteText, planText, presets, prOfMessage, pullRefs } from '../src/core/index.js';
import type { Commit, Config, Facts } from '../src/core/index.js';

const team = presets.team as Config;
const day = (d: number, h = 10) => new Date(Date.UTC(2026, 11, d, h)).toISOString();
const c = (repo: string, sha: string, d: number, message: string, author = 'dev'): Commit => ({ repo, sha, at: day(d), message, author });

// web: login (#45), a typo fix nobody filed, billing (#73), profile (#80)
function facts(): Facts {
  return {
    repos: [
      {
        name: 'web',
        main: [
          c('web', 'a000000', 1, 'Initial'),
          c('web', 'a111111', 3, 'Add login (#10)', 'ann'),
          c('web', 'a222222', 3, 'Fix typo'),
          c('web', 'a333333', 4, 'Merge pull request #11 from bob/73-billing\n\nBilling', 'bob'),
          c('web', 'a444444', 5, 'Profile page (#12)', 'cid'),
        ],
      },
    ],
    pulls: [
      {
        repo: 'web',
        number: 10,
        title: 'Add login',
        branch: 'feature/45-login',
        author: 'ann',
        openedAt: day(2),
        mergedAt: day(3),
        mergeSha: 'a111111',
      },
      { repo: 'web', number: 11, title: 'Billing', branch: '73-billing', author: 'bob', openedAt: day(2), mergedAt: day(4) },
      { repo: 'web', number: 12, title: 'Profile #80', branch: 'profile', author: 'cid', openedAt: day(4), mergedAt: day(5) },
    ],
    deploys: [
      { repo: 'web', env: 'production', sha: 'a000000', at: day(1, 12) },
      { repo: 'web', env: 'staging', sha: 'a444444', at: day(5, 12) },
    ],
    signals: [
      { task: 'web#45', kind: 'checked', by: 'ann', at: day(6) },
      { task: 'web#45', kind: 'approved', by: 'tess', at: day(6, 15) },
      { task: 'web#73', kind: 'checked', by: 'bob', at: day(6) },
      { task: 'web#80', kind: 'approved', by: 'tess', at: day(6, 16) },
    ],
  };
}

const col = (b: ReturnType<typeof board>, id: string) => b.tasks.find((t) => t.id === id)?.column;

describe('refs', () => {
  it('reads tasks from titles, branches and closing words, not from PR numbers', () => {
    expect(commitRefs(c('web', 'x', 1, 'Add login (#10)'))).toEqual([]);
    expect(commitRefs(c('web', 'x', 1, 'Merge pull request #11 from bob/73-billing'))).toEqual([]);
    expect(commitRefs(c('web', 'x', 1, 'Fix validation #45, see acme/api#7'))).toEqual(['web#45', 'acme/api#7']);
    expect(prOfMessage('Add login (#10)')).toBe(10);
    expect(prOfMessage('Merge pull request #11 from bob/x')).toBe(11);
    const pr = {
      repo: 'web',
      number: 3,
      title: 'Login',
      branch: 'feature/45-login',
      body: 'Closes #46 and #47. Mentions #99.',
      openedAt: day(1),
    };
    expect(pullRefs(pr)).toEqual(['web#46', 'web#47', 'web#45']);
    expect(pullRefs({ ...pr, body: '' }, 'tasks')).toEqual(['tasks#45']);
  });
});

describe('board', () => {
  it('lays out the columns of each preset', () => {
    expect(columns(team)).toEqual(['progress', 'merged', 'staging', 'staging:checked', 'ready', 'production', 'done']);
    expect(columns(presets.solo as Config)).toEqual(['progress', 'merged', 'staging', 'production', 'done']);
    expect(columns(presets.vibe as Config)).toEqual(['progress', 'merged', 'production', 'done']);
    expect(columnLabel('staging', team.envs, team.checks, 'ru')).toBe('На стейдже, проверяет разработчик');
    expect(columnLabel('staging:checked', team.envs, team.checks, 'ru')).toBe('На стейдже, проверяет тестировщик');
    expect(columnLabel('merged', team.envs, team.checks)).toBe('Merged to main, not on staging');
  });

  it('works out every column from commits, deploys and sign-offs', () => {
    const b = board(facts(), team, { now: Date.parse(day(7)) });
    expect(col(b, 'web#45')).toBe('ready');
    expect(col(b, 'web#73')).toBe('staging:checked');
    expect(b.tasks.find((t) => t.id === 'web#73')!.title).toBe('Billing');
    expect(col(b, 'web#80')).toBe('ready');
    const t45 = b.tasks.find((t) => t.id === 'web#45')!;
    expect(t45.owner).toBe('ann');
    expect(t45.history.map((h) => [h.column, h.cause])).toEqual([
      ['progress', 'pr-opened'],
      ['merged', 'merged'],
      ['staging', 'deployed'],
      ['staging:checked', 'checked'],
      ['ready', 'approved'],
    ]);
  });

  it('sends a task back and brings the fix to the tester', () => {
    const f = facts();
    f.signals!.push({ task: 'web#45', kind: 'returned', by: 'tess', note: 'button does nothing', at: day(7) });
    f.repos[0].main.push(c('web', 'a555555', 8, 'Fix login button #45', 'ann'));
    f.deploys!.push({ repo: 'web', env: 'staging', sha: 'a555555', at: day(8, 12) });
    const b = board(f, team, { now: Date.parse(day(9)), since: Date.parse(day(6, 23)) });
    const t45 = b.tasks.find((t) => t.id === 'web#45')!;
    expect(t45.column).toBe('staging');
    expect(t45.returns).toBe(1);
    expect(b.notes.map((n) => n.kind)).toEqual(['returned', 'fix-deployed']);
    expect(noteText(b.notes[0], 'ru')).toBe('@ann, задача #45 вернулась с замечанием: «button does nothing»');
    expect(noteText(b.notes[1], 'ru', { tester: '@tess' })).toBe('@tess, к задаче #45 на стейдже выкачена правка №1');
  });

  it('a new commit on a signed-off task takes the sign-off away', () => {
    const f = facts();
    f.repos[0].main.push(c('web', 'a555555', 7, 'Tweak login #45'));
    const b = board(f, team, { now: Date.parse(day(7, 12)) });
    expect(col(b, 'web#45')).toBe('merged');
  });

  it('a PR without a task is the task, and a closed PR stops counting', () => {
    const f: Facts = {
      repos: [{ name: 'app', main: [c('app', 'b1', 1, 'Init'), c('app', 'b2', 2, 'Dark mode (#5)')] }],
      pulls: [
        { repo: 'app', number: 5, title: 'Dark mode', branch: 'lovable/dark', author: 'me', openedAt: day(1), mergedAt: day(2) },
        { repo: 'app', number: 6, title: 'Try charts', branch: 'charts', author: 'me', openedAt: day(1), closedAt: day(2) },
      ],
      deploys: [{ repo: 'app', env: 'production', sha: 'b2', at: day(2, 12) }],
    };
    const b = board(f, presets.vibe as Config, { now: Date.parse(day(3)) });
    expect(col(b, 'app#5')).toBe('production');
    expect(col(b, 'app#6')).toBe('progress');
    expect(col(board(f, presets.vibe as Config, { now: Date.parse(day(9)) }), 'app#5')).toBe('done');
  });
});

describe('releases', () => {
  it('ships up to the first task that is not signed off, and says who waits', () => {
    const b = board(facts(), team, { now: Date.parse(day(7)) });
    const [p] = b.releases;
    expect(p.current).toBe('a000000');
    expect(p.upTo).toBe('a222222');
    expect(p.ships).toEqual(['web#45']);
    expect(p.untracked).toEqual(['a222222']);
    expect(p.blocked).toMatchObject({ task: 'web#73', reason: 'staging:checked' });
    expect(p.waiting).toEqual(['web#80']);
    expect(planText(p, 'ru', team.envs, team.checks)).toEqual([
      'web: можно выкатить до a222222, войдут #45',
      '  без задачи, но поедут тоже: 1 коммит(ов)',
      '  дальше #73 (a333333): на стейдже, проверяет тестировщик',
      '  за ней ждут: #80',
    ]);
  });

  it('does not ship half a task', () => {
    const f = facts();
    // a follow-up for #45 lands after billing; #45 is signed off again, billing is not
    f.repos[0].main.push(c('web', 'a555555', 7, 'Login follow-up #45'));
    f.deploys!.push({ repo: 'web', env: 'staging', sha: 'a555555', at: day(7, 12) });
    f.signals!.push({ task: 'web#45', kind: 'approved', by: 'tess', at: day(8) });
    const [p] = board(f, team, { now: Date.parse(day(8, 12)) }).releases;
    expect(p.upTo).toBeUndefined();
    expect(p.waiting).toContain('web#45');
  });

  it('holds a ready task back for a dependency that is only in main', () => {
    const f = facts();
    f.tasks = [{ id: 'web#80', dependsOn: ['web#99'] }];
    f.repos[0].main.push(c('web', 'a555555', 6, 'Emails #99'));
    const b = board(f, team, { now: Date.parse(day(7)), since: Date.parse(day(6)) });
    const blocked = b.notes.find((n) => n.kind === 'blocked')!;
    expect(noteText(blocked, 'ru', {}, team.envs, team.checks)).toBe(
      '@cid, задача #80 готова к публикации, но связанная #99 пока в main, без неё на прод нельзя',
    );
  });

  it('a task with code in two repos needs both released', () => {
    const f: Facts = {
      repos: [
        { name: 'acme/api', main: [c('acme/api', 'p0', 1, 'Init'), c('acme/api', 'p1', 2, 'Invoices endpoint acme/web#45')] },
        { name: 'acme/web', main: [c('acme/web', 'w0', 1, 'Init'), c('acme/web', 'w1', 3, 'Invoices page #45')] },
      ],
      deploys: [
        { repo: 'acme/api', env: 'production', sha: 'p0', at: day(1, 12) },
        { repo: 'acme/web', env: 'production', sha: 'w0', at: day(1, 12) },
        { repo: 'acme/api', env: 'staging', sha: 'p1', at: day(3, 12) },
        { repo: 'acme/web', env: 'staging', sha: 'w1', at: day(3, 12) },
      ],
    };
    const b = board(f, presets.solo as Config, { now: Date.parse(day(4)) });
    expect(col(b, 'acme/web#45')).toBe('staging');
    const web = b.releases.find((r) => r.repo === 'acme/web')!;
    expect(web.ships).toEqual(['acme/web#45']);
    expect(web.together).toEqual([{ task: 'acme/web#45', repo: 'acme/api' }]);
  });
});

describe('slow tasks', () => {
  it('puts what holds others back first', () => {
    const b = board(facts(), team, { now: Date.parse(day(12)) });
    expect(b.slow[0]).toMatchObject({ id: 'web#73', column: 'staging:checked', holding: ['web#80'] });
    expect(b.slow[0].days).toBe(6);
    expect(b.slow.map((s) => s.id)).toContain('web#45');
  });
});
