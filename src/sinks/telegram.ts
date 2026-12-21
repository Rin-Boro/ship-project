import { noteText, type Lang, type Note, type TaskState, type Topic } from '../core/index.js';

/** Who is who and where messages go, as written in ship-project.json under "telegram". */
export interface TelegramSettings {
  /** group id, like -1001234567890 */
  chat?: number | string;
  /** forum topic for each kind of message; left out means the group's main chat */
  topics?: Partial<Record<Topic, number>>;
  /** GitHub login → Telegram @username or numeric user id */
  people?: Record<string, string | number>;
  /** who hears "ready for testing": one person or several */
  tester?: string | number | (string | number)[];
}

export interface Message {
  topic: Topic;
  text: string;
  /** the notes inside, to remember them once the message is out */
  notes: Note[];
}

export const TOPIC_NAMES: Record<Lang, Record<Topic, string>> = {
  en: { production: 'Production', staging: 'Staging', tests: 'Tests' },
  ru: { production: 'Прод', staging: 'Стейдж', tests: 'Тесты' },
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A Telegram mention: @username notifies by itself, a numeric id needs a link. */
function mention(who: string | number, name: string): string {
  const s = String(who).trim();
  if (/^-?\d+$/.test(s)) return `<a href="tg://user?id=${s}">${esc(name)}</a>`;
  return esc(s.startsWith('@') ? s : `@${s}`);
}

function taskLink(id: string, title?: string): string {
  const m = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(id);
  const label = esc(title ? `${id.replace(/^.*?#/, '#')} ${title}` : id);
  return m ? `<a href="https://github.com/${m[1]}/issues/${m[2]}">${label}</a>` : label;
}

/** A stable name for a note, to remember it was sent. */
export const noteKey = (n: Note) => `${n.kind}:${n.task}:${n.at}`;

export interface RenderOptions {
  lang?: Lang;
  envs?: string[];
  checks?: string[];
  people?: TelegramSettings['people'];
  tester?: TelegramSettings['tester'];
}

/**
 * Notes as Telegram HTML, one message per topic so a deploy of thirty tasks is one message, not thirty.
 * Logins without a Telegram name are written as they are, without @: an @ would ping a stranger.
 */
export function render(notes: Note[], tasks: Map<string, TaskState>, opts: RenderOptions = {}): { messages: Message[]; unknown: string[] } {
  const lang = opts.lang ?? 'en';
  const unknown = new Set<string>();
  const marks: string[] = [];
  // noteText writes plain text; people go in as markers and come back as HTML after escaping
  const mark = (html: string) => `\uE000${marks.push(html) - 1}\uE000`;
  const person = (login: string) => {
    const tg = opts.people?.[login];
    if (tg !== undefined && String(tg).trim()) return mark(mention(tg, login));
    unknown.add(login);
    return mark(esc(login));
  };
  const testers = opts.tester === undefined ? [] : Array.isArray(opts.tester) ? opts.tester : [opts.tester];
  const tester = testers.length ? mark(testers.map((t) => mention(t, lang === 'ru' ? 'тестировщик' : 'tester')).join(' ')) : undefined;

  // the same news about the same task twice in one batch (two deploys of it since the last run) is said once, the latest
  const latest = new Map<string, Note[]>();
  for (const n of notes) {
    const k = `${n.kind}:${n.task}`;
    const same = latest.get(k) ?? [];
    latest.delete(k);
    latest.set(k, [...same, n]);
  }
  const byTopic = new Map<Topic, { text: string; notes: Note[] }[]>();
  for (const group of latest.values()) {
    const n = group[group.length - 1];
    const line = esc(noteText(n, lang, { person, tester }, opts.envs, opts.checks)).replace(/\uE000(\d+)\uE000/g, (_, i) => marks[+i]);
    const text = `${line}\n${taskLink(n.task, tasks.get(n.task)?.title)}`;
    byTopic.set(n.topic, [...(byTopic.get(n.topic) ?? []), { text, notes: group }]);
  }
  // Telegram takes up to 4096 characters a message; split between notes, never inside one
  const messages: Message[] = [];
  for (const [topic, parts] of byTopic) {
    let cur: Message | undefined;
    for (const p of parts) {
      if (cur && cur.text.length + p.text.length + 2 > 4000) cur = undefined;
      if (!cur) messages.push((cur = { topic, text: p.text, notes: [...p.notes] }));
      else {
        cur.text += `\n\n${p.text}`;
        cur.notes.push(...p.notes);
      }
    }
  }
  return { messages, unknown: [...unknown] };
}

/** Telegram HTML back to plain text, for the terminal. */
export const plain = (html: string) =>
  html
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

export interface Sent {
  /** when notify last ran */
  last?: string;
  /** keys of notes already sent, with the time of the note */
  sent: Record<string, string>;
}

/**
 * Which notes still have to go. The first run only remembers what is there:
 * a new bot shouldn't post a month of history into the group.
 */
export function pending(all: Note[], state: Sent, opts: { now: number; force?: boolean }) {
  const first = !state.last && !opts.force;
  // facts can arrive late (a deploy found an hour after it happened), so look a week back;
  // sent keys live longer than that, so nothing in the window goes twice
  const from = state.last ? Date.parse(state.last) - 7 * 86_400_000 : 0;
  const todo = first ? [] : all.filter((n) => (opts.force || Date.parse(n.at) > from) && !state.sent[noteKey(n)]);
  const keep = opts.now - 30 * 86_400_000;
  const sent: Record<string, string> = {};
  for (const [k, at] of Object.entries(state.sent)) if (Date.parse(at) >= keep) sent[k] = at;
  return {
    first,
    todo,
    /** the state to save once the messages are out */
    after: (delivered: Note[]): Sent => {
      for (const n of first ? all : delivered) sent[noteKey(n)] = n.at;
      return { last: new Date(opts.now).toISOString(), sent };
    },
  };
}

export class TelegramError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly migrateTo?: number,
  ) {
    super(message);
  }
}

export interface TgOptions {
  fetch?: typeof fetch;
  /** wait between retries; tests make it instant */
  sleep?: (ms: number) => Promise<void>;
}

/** One Bot API call. Waits and retries when Telegram says "too many requests". */
export async function tg<T = any>(token: string, method: string, params: Record<string, unknown> = {}, opts: TgOptions = {}): Promise<T> {
  const f = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    const res = await f(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(params),
    });
    const body = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: T;
      error_code?: number;
      description?: string;
      parameters?: { retry_after?: number; migrate_to_chat_id?: number };
    };
    if (body.ok) return body.result as T;
    const retry = body.parameters?.retry_after;
    if (body.error_code === 429 && retry && attempt < 3) {
      await sleep(retry * 1000);
      continue;
    }
    const code = body.error_code ?? res.status;
    let hint = '';
    if (code === 401) hint = ': the bot token is wrong (TELEGRAM_BOT_TOKEN)';
    else if (code === 409) hint = ': the bot is already read by a webhook or another program, so updates are not available here';
    else if (body.parameters?.migrate_to_chat_id)
      hint = `: the group became a supergroup, its id is now ${body.parameters.migrate_to_chat_id}`;
    else if (/thread not found/i.test(body.description ?? '')) hint = ': that topic is gone, run ship-project telegram setup again';
    throw new TelegramError(`Telegram ${method}: ${body.description ?? res.status}${hint}`, code, body.parameters?.migrate_to_chat_id);
  }
}

/** Post the messages in order; `done` hears about each one that went out, so a failure halfway loses nothing. */
export async function send(
  token: string,
  s: TelegramSettings,
  messages: Message[],
  opts: TgOptions & { done?: (m: Message) => void } = {},
): Promise<number> {
  let n = 0;
  for (const m of messages) {
    const thread = s.topics?.[m.topic];
    await tg(
      token,
      'sendMessage',
      {
        chat_id: s.chat,
        ...(thread && { message_thread_id: thread }),
        text: m.text,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      },
      opts,
    );
    opts.done?.(m);
    n++;
  }
  return n;
}

export interface Group {
  id: number;
  title: string;
  forum: boolean;
  /** the bot is an admin that may create topics */
  canTopics: boolean;
  admin: boolean;
}

/**
 * Groups the bot was added to lately, from its update queue (Telegram keeps a day of it).
 * Nothing is consumed: the offset isn't moved, so a running bot elsewhere still sees the same updates.
 */
export async function findGroups(token: string, opts: TgOptions = {}): Promise<{ bot: string; groups: Group[] }> {
  const me = await tg<{ id: number; username: string }>(token, 'getMe', {}, opts);
  const updates = await tg<any[]>(token, 'getUpdates', { timeout: 0, allowed_updates: ['message', 'my_chat_member'] }, opts);
  const seen = new Map<number, { title: string }>();
  for (const u of updates) {
    const chat = u.my_chat_member?.chat ?? u.message?.chat;
    if (chat && (chat.type === 'supergroup' || chat.type === 'group')) seen.set(chat.id, { title: chat.title ?? String(chat.id) });
    // left or kicked since: forget it
    const st = u.my_chat_member?.new_chat_member?.status;
    if (chat && (st === 'left' || st === 'kicked')) seen.delete(chat.id);
  }
  const groups: Group[] = [];
  for (const [id, { title }] of seen) groups.push(await groupInfo(token, id, me.id, opts, title));
  return { bot: me.username, groups };
}

export async function groupInfo(token: string, id: number | string, botId: number, opts: TgOptions = {}, title?: string): Promise<Group> {
  const chat = await tg<{ id: number; title?: string; is_forum?: boolean }>(token, 'getChat', { chat_id: id }, opts);
  const member = await tg<{ status: string; can_manage_topics?: boolean }>(token, 'getChatMember', { chat_id: id, user_id: botId }, opts);
  const admin = member.status === 'administrator' || member.status === 'creator';
  return {
    id: chat.id,
    title: chat.title ?? title ?? String(id),
    forum: !!chat.is_forum,
    admin,
    canTopics: admin && (member.status === 'creator' || !!member.can_manage_topics),
  };
}

const COLORS: Record<Topic, number> = { production: 0xfb6f5f, staging: 0xffd67e, tests: 0x6fb9f0 };

/** Make the three topics and say hello in each, so people see what goes where. */
export async function createTopics(
  token: string,
  chat: number | string,
  lang: Lang,
  opts: TgOptions & { have?: Partial<Record<Topic, number>> } = {},
): Promise<Record<Topic, number>> {
  const hello: Record<Lang, Record<Topic, string>> = {
    en: {
      production: 'Here: what is ready for production, what waits for what, and what has shipped.',
      staging: 'Here: tasks that reached staging and wait for their developer to check them.',
      tests: 'Here: work for testers, fixes after a return, and tasks sent back with a note.',
    },
    ru: {
      production: 'Здесь: что готово к проду, что кого ждёт и что уже выехало.',
      staging: 'Здесь: задачи, которые доехали до стейджа и ждут проверки разработчиком.',
      tests: 'Здесь: работа для тестировщиков, правки после возврата и задачи, вернувшиеся с замечанием.',
    },
  };
  const out = { ...opts.have } as Record<Topic, number>;
  for (const topic of ['production', 'staging', 'tests'] as Topic[]) {
    if (out[topic]) continue;
    const t = await tg<{ message_thread_id: number }>(
      token,
      'createForumTopic',
      { chat_id: chat, name: TOPIC_NAMES[lang][topic], icon_color: COLORS[topic] },
      opts,
    );
    out[topic] = t.message_thread_id;
    await tg(token, 'sendMessage', { chat_id: chat, message_thread_id: t.message_thread_id, text: hello[lang][topic] }, opts);
  }
  return out;
}
