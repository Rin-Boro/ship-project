import type { Flow } from './flow.js';
import type { Config, Facts, TaskId } from './types.js';

export interface Blocker {
  sha: string;
  task: TaskId;
  /** the column it's stuck in, or `dependency` */
  reason: string;
  /** for `dependency`: the task it needs */
  waitingOn?: TaskId;
}

export interface ReleasePlan {
  repo: string;
  env: string;
  /** what production runs now; undefined if it was never deployed */
  current?: string;
  /** the newest commit that can go; undefined when nothing new can */
  upTo?: string;
  ships: TaskId[];
  /** commits that name no task: they go too, nobody signed them off */
  untracked: string[];
  blocked?: Blocker;
  /** ready, but stuck behind the blocker */
  waiting: TaskId[];
  /** shipping these here also needs a release of another repo */
  together: { task: TaskId; repo: string }[];
}

/**
 * Production gets a commit, not a task: everything merged before it goes along.
 * So the question is the longest run of commits after what's live in which every task is signed off.
 */
export function planReleases(facts: Facts, flow: Flow, cfg: Config): ReleasePlan[] {
  const prod = cfg.envs[cfg.envs.length - 1];
  const gate = cfg.envs.length > 1 ? cfg.envs[cfg.envs.length - 2] : undefined;
  const column = (t: TaskId) => flow.tasks.get(t)?.column;
  const shipped = (t: TaskId) => column(t) === prod || column(t) === 'done';
  const releasable = (t: TaskId) => {
    const c = column(t);
    if (cfg.checks.length) return c === 'ready';
    return gate ? c === gate : c === 'merged';
  };
  const deps = (t: TaskId) => flow.tasks.get(t)?.dependsOn ?? [];

  const plans: ReleasePlan[] = [];
  for (const repo of facts.repos) {
    const live = flow.deployed.get(repo.name)?.get(prod) ?? -1;
    const plan: ReleasePlan = {
      repo: repo.name,
      env: prod,
      current: repo.main[live]?.sha,
      ships: [],
      untracked: [],
      waiting: [],
      together: [],
    };
    plans.push(plan);
    // the furthest position each task in the run needs, so a task isn't shipped half-done
    const need = new Map<TaskId, number>();
    const untracked: string[] = [];
    let best = live;

    const otherRepos = (t: TaskId) => {
      for (const [r, idx] of flow.taskIdx.get(t) ?? []) {
        if (r === repo.name || (flow.deployed.get(r)?.get(prod) ?? -1) >= idx) continue;
        if (!plan.together.some((x) => x.task === t && x.repo === r)) plan.together.push({ task: t, repo: r });
      }
    };

    for (let i = live + 1; i < repo.main.length; i++) {
      const sha = repo.main[i].sha;
      const tasks = flow.commitTasks.get(`${repo.name}@${sha}`) ?? [];
      if (plan.blocked) {
        for (const t of tasks) if (releasable(t) && !plan.waiting.includes(t) && t !== plan.blocked.task) plan.waiting.push(t);
        continue;
      }
      if (!tasks.length) untracked.push(sha);
      for (const t of tasks) {
        if (shipped(t)) continue;
        if (!releasable(t)) {
          plan.blocked = { sha, task: t, reason: column(t) ?? 'progress' };
          break;
        }
        need.set(t, Math.max(need.get(t) ?? -1, flow.taskIdx.get(t)?.get(repo.name) ?? i));
        otherRepos(t);
        for (const d of deps(t)) {
          if (shipped(d)) continue;
          if (!releasable(d)) {
            plan.blocked = { sha, task: t, reason: 'dependency', waitingOn: d };
            break;
          }
          const di = flow.taskIdx.get(d)?.get(repo.name);
          if (di !== undefined && di > live) need.set(d, Math.max(need.get(d) ?? -1, di));
          otherRepos(d);
        }
        if (plan.blocked) break;
      }
      if (plan.blocked) {
        // the blocked commit's own ready tasks wait too
        for (const t of tasks) if (releasable(t) && t !== plan.blocked.task && !need.has(t)) plan.waiting.push(t);
        continue;
      }
      if ([...need.values()].every((n) => n <= i)) {
        best = i;
        plan.untracked.push(...untracked.splice(0));
      }
    }

    if (best > live) {
      plan.upTo = repo.main[best].sha;
      for (const [t, n] of need) if (n <= best && !shipped(t)) plan.ships.push(t);
    }
    // tasks that were in the run but couldn't be completed before the blocker wait as well
    for (const [t, n] of need) if (n > best && !plan.waiting.includes(t)) plan.waiting.push(t);
    plan.together = plan.together.filter((x) => plan.ships.includes(x.task));
  }
  return plans;
}
