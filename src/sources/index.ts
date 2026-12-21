import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { presets, type PresetName } from '../core/presets.js';
import type { Config, Deploy, Facts, PullRequest, Signal, Task } from '../core/types.js';
import type { TelegramSettings } from '../sinks/telegram.js';
import { gitFacts } from './git.js';
import { githubFacts, githubToken } from './github.js';

export interface Settings extends Config {
  preset?: PresetName;
  /** GitHub environment name → board env */
  environments?: Record<string, string>;
  /** board env → branch that holds what's deployed there */
  branches?: Record<string, string>;
  /** board env → tag pattern */
  tags?: Record<string, string>;
  /** other repos of the same product, as folders next to this one */
  repos?: string[];
  /** the GitHub Projects board to keep in step: a URL or owner/number */
  project?: string;
  /** the board's single-select field, Status unless said otherwise */
  field?: string;
  /** language of column names and messages */
  lang?: 'en' | 'ru';
  /** where messages go and who is who there; the bot token stays in TELEGRAM_BOT_TOKEN */
  telegram?: TelegramSettings;
}

/** ship-project.json in the repo, on top of a preset. */
export function loadSettings(dir: string, preset?: string): Settings {
  const file = join(resolve(dir), 'ship-project.json');
  const own = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Partial<Settings>) : {};
  const name = (preset ?? own.preset ?? 'team') as PresetName;
  const base = presets[name] as Config | undefined;
  if (!base) throw new Error(`Unknown preset ${name}: use team, solo or vibe`);
  return { ...base, ...own, preset: name };
}

export interface CollectOptions {
  /** git only, no GitHub even if a token is around */
  offline?: boolean;
  token?: string;
  fetch?: typeof fetch;
}

const key = (p: PullRequest) => `${p.repo}#${p.number}`;

/** Facts from every repo: git always, GitHub when there's a token and origin is there. */
export async function collect(
  dirs: string[],
  s: Settings,
  opts: CollectOptions = {},
): Promise<{ facts: Facts; warnings: string[]; sources: string[] }> {
  const facts: Required<Facts> = { repos: [], pulls: [], tasks: [], deploys: [], signals: [] };
  const warnings: string[] = [];
  const sources: string[] = [];
  const token = opts.offline ? undefined : (opts.token ?? (await githubToken(resolve(dirs[0] ?? '.'))));

  for (const dir of dirs) {
    const g = await gitFacts(dir, { envs: s.envs, branches: s.branches, tags: s.tags });
    if (!g) {
      warnings.push(`${dir}: not a git repository`);
      continue;
    }
    warnings.push(...g.warnings);
    facts.repos.push(g.repo);
    let pulls = g.pulls;
    let deploys: Deploy[] = g.deploys;
    let tasks: Task[] = [];
    let signals: Signal[] = [];
    let source = 'git';
    if (g.github && token) {
      try {
        const h = await githubFacts(g.github.owner, g.github.name, {
          token,
          envs: s.envs,
          environments: s.environments,
          taskRepo: s.taskRepo,
          fetch: opts.fetch,
        });
        warnings.push(...h.warnings);
        // GitHub knows more about a PR than its merge message; keep the merge-message ones it no longer lists
        const fromHub = new Set(h.pulls.map(key));
        pulls = [...h.pulls, ...pulls.filter((p) => !fromHub.has(key(p)))];
        // a deploy branch and GitHub deployments may both describe the same env; both are true, the replay sorts them by time
        deploys = [...deploys, ...h.deploys];
        tasks = h.tasks;
        signals = h.signals;
        source = 'git + GitHub';
      } catch (err) {
        warnings.push(`${g.repo.name}: ${(err as Error).message}; using git only`);
      }
    } else if (g.github && !opts.offline) warnings.push(`${g.repo.name}: no GitHub token (GITHUB_TOKEN or gh auth login), using git only`);
    sources.push(`${g.repo.name}: ${source}`);
    facts.pulls.push(...pulls);
    facts.deploys.push(...deploys);
    facts.tasks.push(...tasks);
    facts.signals.push(...signals);
  }
  return { facts, warnings, sources };
}
