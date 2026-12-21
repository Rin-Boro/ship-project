import type { ReleasePlan } from './release.js';
import type { Config, TaskId, TaskState } from './types.js';

const DAY = 86_400_000;
// a day on staging waiting for a look is normal, a week is not
const DEFAULT_DAYS: Record<string, number> = { progress: 5, merged: 2, ready: 3, '*': 2 };

export interface SlowTask {
  id: TaskId;
  column: string;
  days: number;
  limit: number;
  returns: number;
  /** days spent in each column so far, current one included */
  spent: Record<string, number>;
  /** tasks that can't move until this one does */
  holding: TaskId[];
}

export function daysIn(task: TaskState, now: number): Record<string, number> {
  const spent: Record<string, number> = {};
  task.history.forEach((h, i) => {
    const end = i + 1 < task.history.length ? Date.parse(task.history[i + 1].at) : now;
    spent[h.column] = (spent[h.column] ?? 0) + (end - Date.parse(h.at)) / DAY;
  });
  return spent;
}

/** Tasks that sat in their column longer than they should, worst first, with what's waiting behind them. */
export function slowTasks(tasks: Map<TaskId, TaskState>, plans: ReleasePlan[], cfg: Config, now = Date.now()): SlowTask[] {
  const prod = cfg.envs[cfg.envs.length - 1];
  const limits = { ...DEFAULT_DAYS, ...cfg.slowDays };
  const holding = new Map<TaskId, Set<TaskId>>();
  const hold = (by: TaskId, t: TaskId) => {
    if (by === t) return;
    if (!holding.has(by)) holding.set(by, new Set());
    holding.get(by)!.add(t);
  };
  for (const t of tasks.values()) for (const d of t.dependsOn) hold(d, t.id);
  for (const p of plans) {
    if (!p.blocked) continue;
    const by = p.blocked.waitingOn ?? p.blocked.task;
    if (p.blocked.waitingOn) hold(by, p.blocked.task);
    for (const t of p.waiting) hold(by, t);
  }

  const out: SlowTask[] = [];
  for (const t of tasks.values()) {
    if (t.column === prod || t.column === 'done') continue;
    const limit = limits[t.column] ?? limits[t.column.split(':')[0]] ?? limits['*'];
    const days = (now - Date.parse(t.since)) / DAY;
    if (days < limit) continue;
    out.push({
      id: t.id,
      column: t.column,
      days: Math.floor(days),
      limit,
      returns: t.returns,
      spent: Object.fromEntries(Object.entries(daysIn(t, now)).map(([k, v]) => [k, Math.round(v * 10) / 10])),
      holding: [...(holding.get(t.id) ?? [])],
    });
  }
  // what holds others back matters more than what's merely old
  return out.sort((a, b) => b.holding.length - a.holding.length || b.days / b.limit - a.days / a.limit);
}
