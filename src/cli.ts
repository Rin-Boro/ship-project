#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { cac } from 'cac';
import pc from 'picocolors';
import { board, columnLabel, noteText, planText, presets, type Config, type Facts, type Lang, type PresetName } from './core/index.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

const cli = cac('ship-project');

cli
  .command('board', 'Show the board worked out from a facts file')
  .option('--facts <file>', 'JSON with repos, pulls, tasks, deploys and signals')
  .option('--preset <name>', 'team, solo or vibe', { default: 'team' })
  .option('--since <date>', 'also print the messages for what happened after this date')
  .option('--lang <lang>', 'en or ru', { default: 'en' })
  .option('--json', 'print the board as JSON')
  .action((opts: { facts?: string; preset: string; since?: string; lang: Lang; json?: boolean }) => {
    if (!opts.facts) {
      console.error('Give a facts file: ship-project board --facts facts.json');
      process.exit(2);
    }
    const cfg = presets[opts.preset as PresetName] as Config | undefined;
    if (!cfg) {
      console.error(`Unknown preset ${opts.preset}: use team, solo or vibe`);
      process.exit(2);
    }
    const facts = JSON.parse(readFileSync(opts.facts, 'utf8')) as Facts;
    const b = board(facts, cfg, { since: opts.since ? Date.parse(opts.since) : undefined });
    if (opts.json) return console.log(JSON.stringify(b, null, 2));

    const ru = opts.lang === 'ru';
    for (const col of b.columns) {
      const here = b.tasks.filter((t) => t.column === col);
      if (!here.length) continue;
      console.log(pc.bold(columnLabel(col, cfg.envs, cfg.checks, opts.lang)));
      for (const t of here)
        console.log(
          `  ${t.id}${t.title ? ` ${t.title}` : ''}${t.owner ? pc.dim(` @${t.owner}`) : ''}${t.returns ? pc.yellow(` ↩${t.returns}`) : ''}`,
        );
    }
    console.log();
    for (const p of b.releases) for (const line of planText(p, opts.lang, cfg.envs, cfg.checks)) console.log(line);
    if (b.slow.length) {
      console.log();
      console.log(pc.bold(ru ? 'Застряли' : 'Stuck'));
      for (const s of b.slow) {
        const days = ru ? `${s.days} дн.` : `${s.days} days`;
        const holding = s.holding.length ? pc.dim(ru ? `, ждут: ${s.holding.join(', ')}` : `, holding ${s.holding.join(', ')}`) : '';
        console.log(`  ${s.id}: ${columnLabel(s.column, cfg.envs, cfg.checks, opts.lang).toLowerCase()}, ${days}${holding}`);
      }
    }
    if (b.notes.length) {
      console.log();
      for (const n of b.notes) console.log(`  [${n.topic}] ${noteText(n, opts.lang, {}, cfg.envs, cfg.checks)}`);
    }
    for (const w of b.warnings) console.log(pc.yellow(`! ${w}`));
  });

cli.command('', 'Show where tasks are').action(() => cli.outputHelp());

cli.help();
cli.version(version);
cli.parse();
