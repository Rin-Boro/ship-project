#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cac } from 'cac';
import pc from 'picocolors';
import { board, columnLabel, noteText, planText, type Board, type Config, type Facts, type Lang } from './core/index.js';
import { createProject, parseProject, syncProject } from './sinks/projects.js';
import { githubToken } from './sources/github.js';
import { collect, loadSettings, type Settings } from './sources/index.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

interface Opts {
  preset?: string;
  since?: string;
  lang?: Lang;
  json?: boolean;
  facts?: string;
  offline?: boolean;
}

function fail(msg: string): never {
  console.error(pc.red(msg));
  process.exit(2);
}

async function load(dirs: string[], opts: Opts) {
  const root = dirs[0] ?? '.';
  let cfg: Settings;
  try {
    cfg = loadSettings(root, opts.preset);
  } catch (err) {
    fail((err as Error).message);
  }
  const lang: Lang = opts.lang ?? cfg.lang ?? 'en';
  let facts: Facts;
  let warnings: string[] = [];
  let sources: string[] = [];
  if (opts.facts) facts = JSON.parse(readFileSync(opts.facts, 'utf8')) as Facts;
  else {
    const list = dirs.length ? dirs : cfg.repos?.length ? ['.', ...cfg.repos.map((r) => resolve(root, r))] : ['.'];
    const got = await collect(list, cfg, { offline: opts.offline });
    ({ facts, warnings, sources } = got);
  }
  const b = board(facts, cfg, { since: opts.since ? Date.parse(opts.since) : undefined });
  return { root, cfg, lang, facts, warnings: [...warnings, ...b.warnings], sources, board: b };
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
const common = (c: ReturnType<typeof cli.command>) =>
  c
    .option('--preset <name>', 'team, solo or vibe (default: from ship-project.json, else team)')
    .option('--lang <lang>', 'en or ru')
    .option('--facts <file>', 'read facts from a JSON file instead of git and GitHub')
    .option('--offline', 'git only, even if a GitHub token is around');

common(cli.command('[...dirs]', 'Where every task is, what can ship, what is stuck'))
  .option('--since <date>', 'also print the messages for what happened after this date')
  .option('--json', 'print the board as JSON')
  .example('ship-project')
  .example('ship-project ../api ../web --lang ru --since 2026-12-20')
  .action(async (dirs: string[], opts: Opts) => {
    const l = await load(dirs, opts);
    if (opts.json) return console.log(JSON.stringify(l.board, null, 2));
    for (const s of l.sources) console.log(pc.dim(s));
    if (l.sources.length) console.log();
    print(l.board, l.cfg, l.lang);
    for (const w of l.warnings) console.log(pc.yellow(`! ${w}`));
  });

common(cli.command('sync [...dirs]', 'Move the cards on the GitHub Projects board'))
  .option('--project <url>', 'the board: a URL or owner/number (default: from ship-project.json)')
  .option('--dry', 'only show what would change')
  .action(async (dirs: string[], opts: Opts & { project?: string; dry?: boolean }) => {
    const l = await load(dirs, opts);
    const ru = l.lang === 'ru';
    const ref = parseProject(opts.project ?? l.cfg.project ?? '');
    if (!ref)
      fail(
        ru
          ? 'Укажи борд: --project <ссылка> или "project" в ship-project.json'
          : 'Which board? --project <url> or "project" in ship-project.json',
      );
    const token = await githubToken(resolve(l.root));
    if (!token) fail(ru ? 'Нужен токен GitHub: GITHUB_TOKEN или gh auth login' : 'A GitHub token is needed: GITHUB_TOKEN or gh auth login');
    const columns = l.board.columns.map((id) => ({ id, label: columnLabel(id, l.cfg.envs, l.cfg.checks, l.lang) }));
    let r;
    try {
      r = await syncProject(ref, l.board.tasks, columns, { token, dry: opts.dry, field: l.cfg.field });
    } catch (err) {
      fail((err as Error).message);
    }
    console.log(pc.bold(`${r.project}${r.url ? pc.dim(` ${r.url}`) : ''}`));
    if (r.options.length)
      console.log(
        `${ru ? (opts.dry ? 'Добавлю колонки' : 'Добавлены колонки') : opts.dry ? 'Will add columns' : 'Added columns'}: ${r.options.join(', ')}`,
      );
    for (const c of r.changes)
      console.log(`  ${c.task}: ${c.added ? pc.green(ru ? 'новая карточка' : 'new card') : (c.from ?? '—')} → ${c.to}`);
    if (!r.changes.length) console.log(pc.dim(ru ? 'Всё уже на своих местах' : 'Everything is already in place'));
    else if (opts.dry)
      console.log(
        pc.dim(ru ? `${r.changes.length} изменений, ничего не записано (--dry)` : `${r.changes.length} changes, nothing written (--dry)`),
      );
    for (const w of [...l.warnings, ...r.warnings]) console.log(pc.yellow(`! ${w}`));
  });

common(cli.command('init [...dirs]', 'Create a GitHub Projects board for these repos and remember it'))
  .option('--owner <login>', 'user or organization that owns the board (default: owner of the first repo)')
  .option('--title <title>', 'board name (default: name of the first repo)')
  .action(async (dirs: string[], opts: Opts & { owner?: string; title?: string }) => {
    const l = await load(dirs, { ...opts, offline: true });
    const ru = l.lang === 'ru';
    const file = join(resolve(l.root), 'ship-project.json');
    const own = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    if (own.project)
      fail(ru ? `Борд уже указан в ship-project.json: ${own.project}` : `ship-project.json already has a board: ${own.project}`);
    const repos = l.facts.repos.map((r) => r.name).filter((n) => n.includes('/'));
    if (!repos.length && !opts.owner) fail(ru ? 'Репозиторий не на GitHub: укажи --owner' : 'No GitHub repo here: give --owner');
    const token = await githubToken(resolve(l.root));
    if (!token) fail(ru ? 'Нужен токен GitHub: GITHUB_TOKEN или gh auth login' : 'A GitHub token is needed: GITHUB_TOKEN or gh auth login');
    const owner = opts.owner ?? repos[0].split('/')[0];
    const title = opts.title ?? (repos[0] ?? owner).split('/').pop()!;
    let made;
    try {
      made = await createProject(owner, title, repos, { token });
    } catch (err) {
      fail((err as Error).message);
    }
    writeFileSync(file, `${JSON.stringify({ ...own, project: made.url, ...(l.lang === 'ru' && !own.lang && { lang: 'ru' }) }, null, 2)}\n`);
    console.log(ru ? `Борд создан: ${made.url}` : `Board created: ${made.url}`);
    console.log(
      pc.dim(ru ? 'Записан в ship-project.json. Дальше: ship-project sync' : 'Saved to ship-project.json. Next: ship-project sync'),
    );
  });

cli.help();
cli.version(version);
cli.parse();
