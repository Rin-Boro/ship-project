import type { Config } from './types.js';

export const presets = {
  // the board that started it: a developer checks on staging, then a tester, then it waits for release
  team: { envs: ['staging', 'production'], checks: ['checked', 'approved'], doneAfterDays: 7 },
  // nobody to sign off: what's on staging can go
  solo: { envs: ['staging', 'production'], checks: [], doneAfterDays: 7 },
  // main goes straight to production, which is how most generated apps live
  vibe: { envs: ['production'], checks: [], doneAfterDays: 3 },
} satisfies Record<string, Config>;

export type PresetName = keyof typeof presets;

/** Columns in board order. Ids are stable; labels come from messages. */
export function columns(cfg: Config): string[] {
  const out = ['progress', 'merged'];
  const pre = cfg.envs.slice(0, -1);
  pre.forEach((env, i) => {
    out.push(env);
    if (i === pre.length - 1) cfg.checks.slice(0, -1).forEach((c) => out.push(`${env}:${c}`));
  });
  if (cfg.checks.length) out.push('ready');
  out.push(cfg.envs[cfg.envs.length - 1], 'done');
  return out;
}
