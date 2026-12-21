import { replay } from './flow.js';
import { notes } from './notify.js';
import { columns } from './presets.js';
import { planReleases } from './release.js';
import { slowTasks } from './slow.js';
import type { Config, Facts } from './types.js';

export * from './types.js';
export { columns, presets, type PresetName } from './presets.js';
export { columnLabel, noteText, planText, type Lang } from './messages.js';
export type { Note, Topic } from './notify.js';
export type { ReleasePlan, Blocker } from './release.js';
export type { SlowTask } from './slow.js';
export { commitRefs, pullRefs, prOfMessage } from './refs.js';

export interface BoardOptions {
  now?: number;
  /** messages for what happened after this moment; none when left out */
  since?: number;
}

/** Everything the core knows, from facts alone. */
export function board(facts: Facts, cfg: Config, opts: BoardOptions = {}) {
  const now = opts.now ?? Date.now();
  const flow = replay(facts, cfg, now);
  const releases = planReleases(facts, flow, cfg);
  return {
    columns: columns(cfg),
    tasks: [...flow.tasks.values()],
    releases,
    slow: slowTasks(flow.tasks, releases, cfg, now),
    notes: opts.since === undefined ? [] : notes(flow.tasks, cfg, opts.since),
    warnings: flow.warnings,
  };
}

export type Board = ReturnType<typeof board>;
