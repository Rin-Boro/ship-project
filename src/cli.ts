#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cac } from 'cac';
import pc from 'picocolors';
import { board, columnLabel, noteText, planText, type Board, type Config, type Facts, type Lang } from './core/index.js';
import { collect, loadSettings } from './sources/index.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

interface Opts {
  preset?: string;
  since?: string;
  lang: Lang;
  json?: boolean;
  facts?: string;
  offline?: boolean;
}

function print(b: Board, cfg: Config, lang: Lang) {
  const ru = lang === 'ru';
  for (const col of b.columns) {
    const here = b.tasks.filter((t) => t.column === col);
    if (!here.length) continue;
    console.log(pc.bold(columnLabel(col, cfg.envs, cfg.checks, lang)));
    for (const t of here)
      console.log(
        `  ${t.id}${t.title ? ` ${t.title}` : ''}${t.owner ? pc.dim(` @${t.owner}`) : ''}${t.returns ? pc.yellow(` ↩${t.returns}`) : ''}`,
      );
  }
  if (!b.tasks.length) console.log(pc.dim(ru ? 'Задач не найдено' : 'No tasks found'));
  console.log();
  for (const p of b.releases) for (const line of planText(p, lang, cfg.envs, cfg.checks)) console.log(line);
  if (b.slow.length) {
    console.log();
    console.log(pc.bold(ru ? 'Застряли' : 'Stuck'));
    for (const s of b.slow) {
      const days = ru ? `${s.days} дн.` : `${s.days} days`;
      const holding = s.holding.length ? pc.dim(ru ? `, ждут: ${s.holding.join(', ')}` : `, holding ${s.holding.join(', ')}`) : '';
      console.log(`  ${s.id}: ${columnLabel(s.column, cfg.envs, cfg.checks, lang).toLowerCase()}, ${days}${holding}`);
    }
  }
  if (b.notes.length) {
    console.log();
    for (const n of b.notes) console.log(`  [${n.topic}] ${noteText(n, lang, {}, cfg.envs, cfg.checks)}`);
  }
}

const cli = cac('ship-project');

cli
  .command('[...dirs]', 'Where every task is, what can ship, what is stuck')
  .option('--preset <name>', 'team, solo or vibe (default: from ship-project.json, else team)')
  .option('--since <date>', 'also print the messages for what happened after this date')
  .option('--lang <lang>', 'en or ru', { default: 'en' })
  .option('--json', 'print the board as JSON')
  .option('--facts <file>', 'read facts from a JSON file instead of git and GitHub')
  .option('--offline', 'git only, even if a GitHub token is around')
  .example('ship-project')
  .example('ship-project ../api ../web --lang ru --since 2026-12-20')
  .action(async (dirs: string[], opts: Opts) => {
    const root = dirs[0] ?? '.';
    let cfg;
    try {
      cfg = loadSettings(root, opts.preset);
    } catch (err) {
      console.error((err as Error).message);
      process.exit(2);
    }
    let facts: Facts;
    let warnings: string[] = [];
    if (opts.facts) facts = JSON.parse(readFileSync(opts.facts, 'utf8')) as Facts;
    else {
      const list = dirs.length ? dirs : cfg.repos?.length ? ['.', ...cfg.repos.map((r) => resolve(root, r))] : ['.'];
      const got = await collect(list, cfg, { offline: opts.offline });
      facts = got.facts;
      warnings = got.warnings;
      if (!opts.json) for (const s of got.sources) console.log(pc.dim(s));
      if (!opts.json) console.log();
    }
    const b = board(facts, cfg, { since: opts.since ? Date.parse(opts.since) : undefined });
    if (opts.json) return console.log(JSON.stringify(b, null, 2));
    print(b, cfg, opts.lang);
    for (const w of [...warnings, ...b.warnings]) console.log(pc.yellow(`! ${w}`));
  });

cli.help();
cli.version(version);
cli.parse();
