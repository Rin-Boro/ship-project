#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { cac } from 'cac';
import pc from 'picocolors';
import {
  board,
  columnLabel,
  noteText,
  planText,
  type Board,
  type Config,
  type Facts,
  type Lang,
  type Note,
  type Topic,
} from './core/index.js';
import { createProject, parseProject, syncProject } from './sinks/projects.js';
import {
  createTopics,
  findGroups,
  groupInfo,
  pending,
  plain,
  render,
  send,
  tg,
  TOPIC_NAMES,
  type Group,
  type Sent,
  type TelegramSettings,
} from './sinks/telegram.js';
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

const botToken = () => process.env.TELEGRAM_BOT_TOKEN?.trim() || undefined;

function readJson<T>(file: string, fallback: T): T {
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : fallback;
}

common(cli.command('notify [...dirs]', 'Tell the Telegram group what happened since the last run'))
  .option('--since <date>', 'send everything after this date that was not sent yet, even on the first run')
  .option('--dry', 'print the messages instead of sending them')
  .option('--state <file>', 'where to remember what was sent (default: .ship-project/sent.json)')
  .example('ship-project notify --dry')
  .action(async (dirs: string[], opts: Opts & { dry?: boolean; state?: string }) => {
    const l = await load(dirs, { ...opts, since: opts.since ?? '1970-01-01' });
    const ru = l.lang === 'ru';
    const t = l.cfg.telegram ?? {};
    const token = botToken();
    if (!opts.dry) {
      if (!token) fail(ru ? 'Нужен токен бота: TELEGRAM_BOT_TOKEN' : 'A bot token is needed: TELEGRAM_BOT_TOKEN');
      if (t.chat === undefined)
        fail(ru ? 'Группа не подключена: запусти ship-project telegram' : 'No group connected yet: run ship-project telegram');
    }
    const stateFile = resolve(opts.state ?? join(resolve(l.root), '.ship-project', 'sent.json'));
    const state = readJson<Sent>(stateFile, { sent: {} });
    const now = Date.now();
    const p = pending(l.board.notes, state, { now, force: !!opts.since });
    const save = (s: Sent) => {
      if (opts.dry) return;
      mkdirSync(dirname(stateFile), { recursive: true });
      writeFileSync(stateFile, `${JSON.stringify(s, null, 2)}\n`);
    };
    for (const w of l.warnings) console.log(pc.yellow(`! ${w}`));
    if (p.first) {
      save(p.after([]));
      console.log(
        ru
          ? `Первый запуск: ${l.board.notes.length} прошлых событий отмечены как отправленные, новые пойдут со следующего запуска.\nОтправить старые: --since 2026-12-01`
          : `First run: ${l.board.notes.length} past events marked as sent, new ones go from the next run.\nTo send old ones: --since 2026-12-01`,
      );
      return;
    }
    const tasks = new Map(l.board.tasks.map((x) => [x.id, x]));
    const { messages, unknown } = render(p.todo, tasks, { lang: l.lang, envs: l.cfg.envs, checks: l.cfg.checks, ...t });
    if (!messages.length) {
      save(p.after([]));
      return console.log(pc.dim(ru ? 'Новых событий нет' : 'Nothing new'));
    }
    const names = TOPIC_NAMES[l.lang];
    if (opts.dry) {
      for (const m of messages) console.log(`${pc.bold(`[${names[m.topic]}]`)}\n${plain(m.text)}\n`);
      console.log(
        pc.dim(ru ? `${messages.length} сообщ., ничего не отправлено (--dry)` : `${messages.length} message(s), nothing sent (--dry)`),
      );
    } else {
      const delivered: Note[] = [];
      try {
        await send(token!, t, messages, { done: (m) => delivered.push(...m.notes) });
      } catch (err) {
        save(p.after(delivered));
        fail((err as Error).message);
      }
      save(p.after(delivered));
      const by = messages.reduce<Record<string, number>>((a, m) => ({ ...a, [names[m.topic]]: (a[names[m.topic]] ?? 0) + 1 }), {});
      console.log(
        `${ru ? 'Отправлено' : 'Sent'}: ${Object.entries(by)
          .map(([k, v]) => `${k} ${v}`)
          .join(', ')}`,
      );
    }
    if (unknown.length)
      console.log(
        pc.yellow(
          ru
            ? `! без упоминания, нет в telegram.people: ${unknown.join(', ')}`
            : `! not mentioned, missing from telegram.people: ${unknown.join(', ')}`,
        ),
      );
  });

common(cli.command('telegram [...dirs]', 'Connect a Telegram group: find it, make the topics, remember them'))
  .option('--chat <id>', 'the group id, when the bot is in several groups')
  .action(async (dirs: string[], opts: Opts & { chat?: string }) => {
    const l = await load(dirs, opts);
    const ru = l.lang === 'ru';
    const token = botToken();
    if (!token)
      fail(
        ru
          ? 'Нужен токен бота: создай бота у @BotFather и положи токен в TELEGRAM_BOT_TOKEN'
          : 'A bot token is needed: make a bot with @BotFather and put its token in TELEGRAM_BOT_TOKEN',
      );
    const file = join(resolve(l.root), 'ship-project.json');
    const own = readJson<Record<string, any>>(file, {});
    let group: Group;
    let bot: string;
    try {
      const me = await tg<{ id: number; username: string }>(token, 'getMe');
      bot = me.username;
      if (opts.chat) group = await groupInfo(token, opts.chat, me.id);
      else {
        const found = await findGroups(token);
        if (!found.groups.length)
          fail(
            ru
              ? `Бот @${bot} пока не видит ни одной группы. Добавь его в группу админом (можно управлять темами), напиши там что-нибудь и запусти снова.`
              : `@${bot} sees no group yet. Add it to the group as an admin that may manage topics, write something there and run this again.`,
          );
        if (found.groups.length > 1) {
          console.log(
            ru ? 'Бот состоит в нескольких группах, выбери одну через --chat:' : 'The bot is in several groups, pick one with --chat:',
          );
          for (const g of found.groups) console.log(`  ${g.id}  ${g.title}`);
          process.exit(2);
        }
        group = found.groups[0];
      }
    } catch (err) {
      fail((err as Error).message);
    }
    const old: TelegramSettings = own.telegram ?? {};
    const next: TelegramSettings = { ...old, chat: group.id };
    if (String(old.chat) !== String(group.id)) delete next.topics;
    if (!group.forum)
      console.log(
        pc.yellow(
          ru
            ? '! В группе не включены темы: все сообщения пойдут в общий чат. Включи темы в настройках группы и запусти снова.'
            : '! Topics are off in this group: everything goes to the main chat. Turn topics on in the group settings and run this again.',
        ),
      );
    else if (!group.canTopics)
      console.log(
        pc.yellow(
          ru
            ? '! Боту нельзя создавать темы: сделай его админом с правом «Управление темами» и запусти снова.'
            : '! The bot may not create topics: make it an admin that may manage topics and run this again.',
        ),
      );
    else
      try {
        next.topics = await createTopics(token, group.id, l.lang, { have: next.topics });
      } catch (err) {
        fail((err as Error).message);
      }
    // everyone the board knows, so filling in Telegram names is the only thing left
    const logins = [...new Set(l.board.tasks.map((x) => x.owner).filter((x): x is string => !!x))].sort();
    next.people = { ...Object.fromEntries(logins.map((x) => [x, ''])), ...old.people };
    writeFileSync(file, `${JSON.stringify({ ...own, telegram: next }, null, 2)}\n`);
    console.log(`${ru ? 'Бот' : 'Bot'} @${bot}, ${ru ? 'группа' : 'group'} «${group.title}» (${group.id})`);
    if (next.topics)
      console.log(
        `${ru ? 'Темы' : 'Topics'}: ${(Object.keys(next.topics) as Topic[]).map((k) => `${TOPIC_NAMES[l.lang][k]} ${next.topics![k]}`).join(', ')}`,
      );
    const empty = Object.entries(next.people).filter(([, v]) => !String(v).trim());
    console.log(pc.dim(ru ? 'Записано в ship-project.json.' : 'Saved to ship-project.json.'));
    if (empty.length)
      console.log(
        ru
          ? `Впиши Telegram-ники в telegram.people (${empty.length} без ника) и тестировщика в telegram.tester, потом: ship-project notify`
          : `Fill in Telegram names in telegram.people (${empty.length} empty) and the tester in telegram.tester, then: ship-project notify`,
      );
    else console.log(ru ? 'Дальше: ship-project notify' : 'Next: ship-project notify');
  });

cli.help();
cli.version(version);
cli.parse();
