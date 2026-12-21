import type { Config, TaskId, TaskState } from './types.js';

export type Topic = 'staging' | 'tests' | 'production';

export type Note =
  /** sent back with a note: the owner has to fix it */
  | { kind: 'returned'; task: TaskId; to?: string; by?: string; note?: string; at: string; topic: Topic }
  /** first time on the check environment: the owner checks it */
  | { kind: 'deployed'; task: TaskId; to?: string; env: string; at: string; topic: Topic }
  /** a fix after a return reached the check environment: the tester looks again */
  | { kind: 'fix-deployed'; task: TaskId; to: 'tester'; fix: number; env: string; at: string; topic: Topic }
  /** the developer checked it: the tester's turn */
  | { kind: 'to-test'; task: TaskId; to: 'tester'; at: string; topic: Topic }
  | { kind: 'ready'; task: TaskId; to?: string; at: string; topic: Topic }
  /** ready, but a task it depends on isn't */
  | { kind: 'blocked'; task: TaskId; to?: string; waitingOn: TaskId; column: string; at: string; topic: Topic }
  | { kind: 'shipped'; task: TaskId; to?: string; env: string; at: string; topic: Topic };

/**
 * What to tell people about everything that happened after `since`.
 * Only moves that need someone to act, or that someone waits for, become messages.
 */
export function notes(tasks: Map<TaskId, TaskState>, cfg: Config, since: number): Note[] {
  const prod = cfg.envs[cfg.envs.length - 1];
  const gate = cfg.envs.length > 1 ? cfg.envs[cfg.envs.length - 2] : undefined;
  const out: Note[] = [];
  for (const t of tasks.values()) {
    let returns = 0;
    t.history.forEach((h, i) => {
      if (h.cause === 'returned') returns++;
      if (Date.parse(h.at) <= since) return;
      const prev = t.history[i - 1]?.column;
      const base = { task: t.id, at: h.at };
      if (h.cause === 'returned') out.push({ kind: 'returned', ...base, to: t.owner, by: h.by, note: h.note, topic: 'tests' });
      else if (gate && h.column === gate && prev !== gate) {
        if (returns && cfg.checks.length)
          out.push({ kind: 'fix-deployed', ...base, to: 'tester', fix: returns, env: gate, topic: 'tests' });
        else if (cfg.checks.length) out.push({ kind: 'deployed', ...base, to: t.owner, env: gate, topic: 'staging' });
      } else if (gate && h.column.startsWith(`${gate}:`)) out.push({ kind: 'to-test', ...base, to: 'tester', topic: 'tests' });
      else if (h.column === 'ready') {
        const waitingOn = t.dependsOn.find((d) => {
          const c = tasks.get(d)?.column;
          return c !== 'ready' && c !== prod && c !== 'done';
        });
        if (waitingOn)
          out.push({
            kind: 'blocked',
            ...base,
            to: t.owner,
            waitingOn,
            column: tasks.get(waitingOn)?.column ?? 'progress',
            topic: 'production',
          });
        else out.push({ kind: 'ready', ...base, to: t.owner, topic: 'production' });
      } else if (h.column === prod && prev !== 'done') out.push({ kind: 'shipped', ...base, to: t.owner, env: prod, topic: 'production' });
    });
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
