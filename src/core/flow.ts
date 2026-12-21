import { commitRefs, prOfMessage, pullRefs, taskId } from './refs.js';
import type { Config, Facts, TaskId, TaskState, Transition } from './types.js';

type Cause = Transition['cause'];

interface Live {
  state: TaskState;
  /** highest index on main per repo */
  idx: Map<string, number>;
  open: Set<string>;
  merged: boolean;
  checks: Set<string>;
  /** sent back and nothing merged since */
  waitingFix: boolean;
  closed: boolean;
}

type Ev =
  | { t: number; order: number; kind: 'pr-opened' | 'pr-closed'; repo: string; pr: number; tasks: TaskId[]; by?: string; title?: string }
  | { t: number; order: number; kind: 'merged'; repo: string; idx: number; tasks: TaskId[]; by?: string }
  | { t: number; order: number; kind: 'deployed'; repo: string; env: string; idx: number }
  | { t: number; order: number; kind: 'checked' | 'approved' | 'returned'; task: TaskId; by?: string; note?: string }
  | { t: number; order: number; kind: 'closed'; task: TaskId };

const ms = (s: string) => Date.parse(s);
const iso = (t: number) => new Date(t).toISOString();
const DAY = 86_400_000;

export interface Flow {
  tasks: Map<TaskId, TaskState>;
  /** per repo: sha → position on main */
  position: Map<string, Map<string, number>>;
  /** per repo and env: what's deployed now, as a position on main */
  deployed: Map<string, Map<string, number>>;
  /** tasks per commit, for release planning */
  commitTasks: Map<string, TaskId[]>;
  /** last commit position of each task per repo */
  taskIdx: Map<TaskId, Map<string, number>>;
  warnings: string[];
}

/**
 * Replays everything that happened, in time order, and records where each task was at every moment.
 * The board is the last frame; the history is what makes "stuck for 9 days" possible.
 */
export function replay(facts: Facts, cfg: Config, now = Date.now()): Flow {
  const warnings: string[] = [];
  const position = new Map<string, Map<string, number>>();
  const commitTasks = new Map<string, TaskId[]>();
  const known = new Map((facts.tasks ?? []).map((t) => [t.id, t]));
  const pullTasks = new Map<string, TaskId[]>();
  const prOwner = new Map<TaskId, string>();
  const evs: Ev[] = [];

  for (const p of facts.pulls ?? []) {
    let tasks = pullRefs(p, cfg.taskRepo);
    // a PR that names no task is its own task: generated code rarely comes with issues
    if (!tasks.length) tasks = [taskId(p.repo, p.number)];
    pullTasks.set(`${p.repo}#${p.number}`, tasks);
    for (const t of tasks) if (p.author && !prOwner.has(t)) prOwner.set(t, p.author);
    evs.push({ t: ms(p.openedAt), order: 0, kind: 'pr-opened', repo: p.repo, pr: p.number, tasks, by: p.author, title: p.title });
    if (p.closedAt && !p.mergedAt) evs.push({ t: ms(p.closedAt), order: 1, kind: 'pr-closed', repo: p.repo, pr: p.number, tasks });
  }

  for (const r of facts.repos) {
    const pos = new Map<string, number>();
    position.set(r.name, pos);
    r.main.forEach((c, i) => {
      pos.set(c.sha, i);
      const pr = c.pr ?? prOfMessage(c.message);
      const tasks = [...new Set([...commitRefs(c, cfg.taskRepo), ...(pr !== undefined ? (pullTasks.get(`${r.name}#${pr}`) ?? []) : [])])];
      commitTasks.set(`${r.name}@${c.sha}`, tasks);
      // the PR is no longer open once its merge is on main; closing it first keeps "merged" as the reason the card moved
      if (pr !== undefined) evs.push({ t: ms(c.at), order: 1, kind: 'pr-closed', repo: r.name, pr, tasks });
      if (tasks.length) evs.push({ t: ms(c.at), order: 1, kind: 'merged', repo: r.name, idx: i, tasks, by: c.author });
    });
  }

  for (const d of facts.deploys ?? []) {
    if (d.ok === false) continue;
    const idx = position.get(d.repo)?.get(d.sha);
    if (idx === undefined) {
      warnings.push(`${d.env} in ${d.repo} runs ${d.sha.slice(0, 7)}, which isn't on main`);
      continue;
    }
    if (!cfg.envs.includes(d.env)) continue;
    evs.push({ t: ms(d.at), order: 2, kind: 'deployed', repo: d.repo, env: d.env, idx });
  }
  for (const s of facts.signals ?? []) evs.push({ t: ms(s.at), order: 3, kind: s.kind, task: s.task, by: s.by, note: s.note });
  for (const t of known.values()) if (t.closedAt) evs.push({ t: ms(t.closedAt), order: 4, kind: 'closed', task: t.id });

  // two deploys in the same second (a deploy branch rewritten at once): the newer code is the one that stayed
  evs.sort((a, b) => a.t - b.t || a.order - b.order || (a.kind === 'deployed' && b.kind === 'deployed' ? a.idx - b.idx : 0));

  const live = new Map<TaskId, Live>();
  const get = (id: TaskId): Live => {
    let l = live.get(id);
    if (!l) {
      const t = known.get(id);
      l = {
        state: {
          id,
          title: t?.title,
          owner: t?.assignee,
          column: '',
          since: '',
          history: [],
          returns: 0,
          commits: {},
          pulls: [],
          dependsOn: t?.dependsOn ?? [],
        },
        idx: new Map(),
        open: new Set(),
        merged: false,
        checks: new Set(),
        waitingFix: false,
        closed: false,
      };
      live.set(id, l);
    }
    return l;
  };
  const deployed = new Map<string, Map<string, number>>();
  const checkEnv = cfg.envs.length > 1 ? cfg.envs[cfg.envs.length - 2] : undefined;
  const prod = cfg.envs[cfg.envs.length - 1];

  // the furthest environment that has every commit of the task
  const reach = (l: Live): number => {
    let best = -1;
    cfg.envs.forEach((env, i) => {
      for (const [repo, idx] of l.idx) if ((deployed.get(repo)?.get(env) ?? -1) < idx) return;
      best = i;
    });
    return best;
  };

  const columnOf = (l: Live): string => {
    // GitHub closes an issue as soon as its PR is merged, so closing only means something for work that never shipped
    if (l.closed && !l.merged && !l.open.size) return 'done';
    if (l.waitingFix || l.open.size || !l.merged) return 'progress';
    const r = reach(l);
    if (r < 0) return 'merged';
    const env = cfg.envs[r];
    if (env === prod) return prod;
    if (env !== checkEnv || !cfg.checks.length) return env;
    // an approval covers the steps before it: the tester checked it too
    let done = 0;
    cfg.checks.forEach((c, i) => l.checks.has(c) && (done = i + 1));
    if (done === cfg.checks.length) return 'ready';
    return done === 0 ? env : `${env}:${cfg.checks[done - 1]}`;
  };

  const move = (l: Live, t: number, cause: Cause, by?: string, note?: string) => {
    const column = columnOf(l);
    if (column === l.state.column) return;
    l.state.column = column;
    l.state.since = iso(t);
    l.state.history.push({ column, at: iso(t), cause, ...(by && { by }), ...(note && { note }) });
  };

  for (const e of evs) {
    switch (e.kind) {
      case 'pr-opened':
        for (const id of e.tasks) {
          const l = get(id);
          l.open.add(`${e.repo}#${e.pr}`);
          // no issue behind it: the PR's title is the best name there is
          l.state.title ??= e.title;
          if (!l.state.pulls.includes(`${e.repo}#${e.pr}`)) l.state.pulls.push(`${e.repo}#${e.pr}`);
          move(l, e.t, 'pr-opened', e.by);
        }
        break;
      case 'pr-closed':
        for (const id of e.tasks) {
          const l = live.get(id);
          if (!l?.open.delete(`${e.repo}#${e.pr}`)) continue;
          move(l, e.t, 'pr-closed');
        }
        break;
      case 'merged':
        for (const id of e.tasks) {
          const l = get(id);
          l.idx.set(e.repo, Math.max(l.idx.get(e.repo) ?? -1, e.idx));
          l.merged = true;
          l.waitingFix = false;
          // new code means the old sign-offs no longer say anything about it
          l.checks.clear();
          move(l, e.t, 'merged', e.by);
        }
        break;
      case 'deployed': {
        let envs = deployed.get(e.repo);
        if (!envs) deployed.set(e.repo, (envs = new Map()));
        envs.set(e.env, e.idx);
        for (const l of live.values()) if (l.idx.has(e.repo)) move(l, e.t, 'deployed');
        break;
      }
      case 'checked':
      case 'approved': {
        const l = get(e.task);
        l.checks.add(e.kind);
        move(l, e.t, e.kind, e.by, e.note);
        break;
      }
      case 'returned': {
        const l = get(e.task);
        l.checks.clear();
        l.waitingFix = true;
        l.state.returns++;
        move(l, e.t, 'returned', e.by, e.note);
        break;
      }
      case 'closed': {
        const l = get(e.task);
        l.closed = true;
        move(l, e.t, 'closed');
        break;
      }
    }
  }

  const tasks = new Map<TaskId, TaskState>();
  const taskIdx = new Map<TaskId, Map<string, number>>();
  for (const [id, l] of live) {
    // quiet in production long enough: done, at the moment it became so
    if (l.state.column === prod && cfg.doneAfterDays !== undefined) {
      const at = ms(l.state.since) + cfg.doneAfterDays * DAY;
      if (at <= now) {
        l.closed = true;
        l.state.column = 'done';
        l.state.since = iso(at);
        l.state.history.push({ column: 'done', at: iso(at), cause: 'time' });
      }
    }
    for (const [repo, i] of l.idx) l.state.commits[repo] = facts.repos.find((r) => r.name === repo)!.main[i].sha;
    l.state.owner ??= prOwner.get(id);
    if (l.state.column) tasks.set(id, l.state);
    taskIdx.set(id, l.idx);
  }
  return { tasks, position, deployed, commitTasks, taskIdx, warnings };
}
