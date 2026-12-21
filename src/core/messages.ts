import type { Note } from './notify.js';
import type { ReleasePlan } from './release.js';

export type Lang = 'en' | 'ru';

const COLUMNS: Record<Lang, Record<string, string>> = {
  en: {
    progress: 'In progress',
    merged: 'Merged to main, not on {env}',
    env: 'On {env}',
    'env:checked': 'On {env}, tester is checking',
    'env:first': 'On {env}, developer is checking',
    ready: 'Ready for release',
    prod: 'In {env}',
    done: 'Done',
  },
  ru: {
    progress: 'В работе',
    merged: 'Смерджено в main, но не на {env}',
    env: 'На {env}',
    'env:checked': 'На {env}, проверяет тестировщик',
    'env:first': 'На {env}, проверяет разработчик',
    ready: 'Готово к релизу',
    prod: 'На {env}',
    done: 'Завершено',
  },
};

const ENV_RU: Record<string, string> = { staging: 'стейдже', production: 'проде', preview: 'превью', dev: 'деве' };
const envName = (env: string, lang: Lang) => (lang === 'ru' ? (ENV_RU[env] ?? env) : env);

/** A column id as people read it. `envs` and `checks` decide what "On staging" means on this board. */
export function columnLabel(id: string, envs: string[], checks: string[], lang: Lang = 'en'): string {
  const L = COLUMNS[lang];
  const prod = envs[envs.length - 1];
  const fill = (s: string, env: string) => s.replace('{env}', envName(env, lang));
  if (id === 'progress' || id === 'ready' || id === 'done') return L[id];
  if (id === 'merged') return fill(L.merged, envs[0]);
  if (id === prod) return fill(L.prod, prod);
  const [env, step] = id.split(':');
  if (step) return fill(L['env:checked'], env);
  const gate = envs.length > 1 ? envs[envs.length - 2] : undefined;
  return fill(env === gate && checks.length ? L['env:first'] : L.env, env);
}

const T: Record<Lang, Record<Note['kind'], string>> = {
  en: {
    returned: '{to}, task {task} came back with a note{note}',
    deployed: '{to}, task {task} is on {env}: check it',
    'fix-deployed': '{to}, fix #{fix} for task {task} is on {env}',
    'to-test': '{to}, task {task} is checked by the developer and ready for testing',
    ready: '{to}, task {task} is ready for production',
    blocked: '{to}, task {task} is ready, but task {waitingOn} is only {column}: production has to wait for it',
    shipped: '{to}, task {task} is in {env}',
  },
  ru: {
    returned: '{to}, задача {task} вернулась с замечанием{note}',
    deployed: '{to}, задача {task} на {env}: проверь её',
    'fix-deployed': '{to}, к задаче {task} на {env} выкачена правка №{fix}',
    'to-test': '{to}, задача {task} проверена разработчиком и готова к тестированию',
    ready: '{to}, задача {task} готова к проду',
    blocked: '{to}, задача {task} готова к публикации, но связанная {waitingOn} пока {column}, без неё на прод нельзя',
    shipped: '{to}, задача {task} на {env}',
  },
};

const short = (task: string) => task.replace(/^.*?#/, '#');

export interface Who {
  /** how to address a person: a GitHub login in, a Telegram mention out */
  person?: (login: string) => string;
  tester?: string;
}

export function noteText(
  n: Note,
  lang: Lang = 'en',
  who: Who = {},
  envs: string[] = ['staging', 'production'],
  checks: string[] = [],
): string {
  const person = (login?: string) =>
    login === 'tester' ? (who.tester ?? (lang === 'ru' ? 'Тестировщик' : 'Tester')) : login ? (who.person?.(login) ?? `@${login}`) : '';
  const vars: Record<string, string> = {
    to: person(n.to),
    task: short(n.task),
    env: 'env' in n ? envName(n.env, lang) : '',
    fix: 'fix' in n ? String(n.fix) : '',
    note: 'note' in n && n.note ? `: «${n.note}»` : '',
    waitingOn: 'waitingOn' in n ? short(n.waitingOn) : '',
    column: 'column' in n ? where(n.column, envs, checks, lang) : '',
  };
  const text = T[lang][n.kind].replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');
  // no owner known: drop the address, keep the sentence
  return text.replace(/^, /, '').replace(/^./, (c) => c.toUpperCase());
}

// "only in main", "only on staging": where the dependency is stuck, as a short phrase
function where(column: string, envs: string[], checks: string[], lang: Lang): string {
  if (column === 'merged') return lang === 'ru' ? 'в main' : 'in main';
  if (column === 'progress') return lang === 'ru' ? 'в работе' : 'in progress';
  return columnLabel(column, envs, checks, lang).toLowerCase();
}

export function planText(p: ReleasePlan, lang: Lang = 'en', envs: string[] = ['staging', 'production'], checks: string[] = []): string[] {
  const ru = lang === 'ru';
  const out: string[] = [];
  const list = (ts: string[]) =>
    ts.length > 12
      ? `${ts.slice(0, 12).map(short).join(', ')} ${ru ? `и ещё ${ts.length - 12}` : `and ${ts.length - 12} more`}`
      : ts.map(short).join(', ');
  if (p.upTo) {
    out.push(
      ru
        ? `${p.repo}: можно выкатить до ${p.upTo.slice(0, 7)}${p.ships.length ? `, войдут ${list(p.ships)}` : ''}`
        : `${p.repo}: can ship up to ${p.upTo.slice(0, 7)}${p.ships.length ? `, with ${list(p.ships)}` : ''}`,
    );
    if (p.untracked.length)
      out.push(
        ru ? `  без задачи, но поедут тоже: ${p.untracked.length} коммит(ов)` : `  ${p.untracked.length} commit(s) without a task go too`,
      );
    for (const x of p.together)
      out.push(ru ? `  ${short(x.task)} нужен и релиз ${x.repo}` : `  ${short(x.task)} also needs a release of ${x.repo}`);
  } else out.push(ru ? `${p.repo}: выкатывать нечего` : `${p.repo}: nothing can ship yet`);
  if (p.blocked) {
    const b = p.blocked;
    const why =
      b.reason === 'dependency'
        ? ru
          ? `ждёт ${short(b.waitingOn!)}`
          : `waits for ${short(b.waitingOn!)}`
        : where(b.reason, envs, checks, lang);
    out.push(ru ? `  дальше ${short(b.task)} (${b.sha.slice(0, 7)}): ${why}` : `  next is ${short(b.task)} (${b.sha.slice(0, 7)}): ${why}`);
    if (p.waiting.length) out.push(ru ? `  за ней ждут: ${list(p.waiting)}` : `  waiting behind it: ${list(p.waiting)}`);
  }
  return out;
}
