import { describe, expect, it } from 'vitest';
import type { Note, TaskState } from '../src/core/index.js';
import { createTopics, findGroups, noteKey, pending, plain, render, send, tg } from '../src/sinks/telegram.js';

const task = (id: string, title?: string): TaskState => ({
  id,
  title,
  column: 'staging',
  since: '2026-12-20T10:00:00Z',
  history: [],
  returns: 0,
  commits: {},
  pulls: [],
  dependsOn: [],
});
const tasks = new Map([
  ['acme/web#45', task('acme/web#45', 'Вход по <email>')],
  ['acme/web#73', task('acme/web#73', 'Оплата')],
]);

const returned: Note = {
  kind: 'returned',
  task: 'acme/web#45',
  to: 'ann',
  by: 'qa',
  note: 'кнопка не жмётся & всё',
  at: '2026-12-21T10:00:00Z',
  topic: 'tests',
};
const fix: Note = {
  kind: 'fix-deployed',
  task: 'acme/web#45',
  to: 'tester',
  fix: 2,
  env: 'staging',
  at: '2026-12-21T11:00:00Z',
  topic: 'tests',
};
const ready: Note = { kind: 'ready', task: 'acme/web#73', to: 'bob', at: '2026-12-21T12:00:00Z', topic: 'production' };

// a Bot API that records calls and answers from a table
function fakeBot(answers: Record<string, (p: any) => unknown> = {}) {
  const calls: { method: string; params: any }[] = [];
  const fetch = (async (url: string, init: { body: string }) => {
    const method = url.split('/').pop()!;
    const params = JSON.parse(init.body);
    calls.push({ method, params });
    const a = answers[method];
    const out = a ? a(params) : true;
    const body = out && typeof out === 'object' && 'ok' in out ? out : { ok: true, result: out };
    return { ok: true, status: 200, json: async () => body };
  }) as unknown as typeof globalThis.fetch;
  return { calls, fetch };
}

describe('Telegram messages', () => {
  it('mentions people by Telegram name or id, escapes the rest and links the task', () => {
    const r = render([returned, fix, ready], tasks, {
      lang: 'ru',
      people: { ann: 'ann_tg', bob: 42 },
      tester: ['@qa_kate', '@qa_max'],
    });
    expect(r.unknown).toEqual([]);
    expect(r.messages).toHaveLength(2);
    const [tests, prod] = r.messages;
    expect(tests.topic).toBe('tests');
    expect(tests.notes).toEqual([returned, fix]);
    expect(tests.text).toBe(
      '@ann_tg, задача #45 вернулась с замечанием: «кнопка не жмётся &amp; всё»\n' +
        '<a href="https://github.com/acme/web/issues/45">#45 Вход по &lt;email&gt;</a>\n\n' +
        '@qa_kate @qa_max, к задаче #45 на стейдже выкачена правка №2\n' +
        '<a href="https://github.com/acme/web/issues/45">#45 Вход по &lt;email&gt;</a>',
    );
    expect(prod.text).toContain('<a href="tg://user?id=42">bob</a>, задача #73 готова к проду');
    expect(plain(prod.text)).toBe('bob, задача #73 готова к проду\n#73 Оплата');
  });

  it('never puts an @ before a GitHub login it cannot map', () => {
    const r = render([ready], tasks, { lang: 'en', people: { bob: '' } });
    expect(r.unknown).toEqual(['bob']);
    expect(r.messages[0].text.startsWith('bob, task #73 is ready for production')).toBe(true);
  });

  it('says the same news about a task once per batch', () => {
    const again: Note = { ...fix, fix: 3, at: '2026-12-21T12:30:00Z' };
    const r = render([fix, ready, again], tasks, { lang: 'ru' });
    const tests = r.messages.find((m) => m.topic === 'tests')!;
    expect(plain(tests.text)).toBe('Тестировщик, к задаче #45 на стейдже выкачена правка №3\n#45 Вход по <email>');
    expect(tests.notes).toEqual([fix, again]);
  });

  it('splits a long batch between notes', () => {
    const many: Note[] = Array.from({ length: 80 }, (_, i) => ({
      ...ready,
      task: `acme/web#${1000 + i}`,
      at: `2026-12-21T12:${String(i % 60).padStart(2, '0')}:00Z`,
    }));
    const titles = new Map(many.map((n) => [n.task, task(n.task, 'очень длинное название задачи '.repeat(3))]));
    const r = render(many, titles, { lang: 'ru' });
    expect(r.messages.length).toBeGreaterThan(1);
    expect(r.messages.every((m) => m.text.length <= 4000)).toBe(true);
    expect(r.messages.flatMap((m) => m.notes)).toHaveLength(80);
  });
});

describe('what is still to send', () => {
  const now = Date.parse('2026-12-21T13:00:00Z');

  it('sends nothing on the first run but remembers everything', () => {
    const p = pending([returned, ready], { sent: {} }, { now });
    expect(p.first).toBe(true);
    expect(p.todo).toEqual([]);
    const s = p.after([]);
    expect(Object.keys(s.sent)).toEqual([noteKey(returned), noteKey(ready)]);
    expect(s.last).toBe('2026-12-21T13:00:00.000Z');
  });

  it('then sends only new notes, and old ones only when asked', () => {
    const state = { last: '2026-12-21T10:30:00Z', sent: { [noteKey(returned)]: returned.at } };
    expect(pending([returned, fix, ready], state, { now }).todo).toEqual([fix, ready]);
    const old: Note = { ...ready, task: 'acme/web#1', at: '2026-11-01T10:00:00Z' };
    expect(pending([old, fix], state, { now }).todo).toEqual([fix]);
    expect(pending([old, fix], { sent: {} }, { now, force: true }).todo).toEqual([old, fix]);
  });

  it('forgets keys after a month', () => {
    const state = { last: '2026-12-20T00:00:00Z', sent: { 'ready:x#1:2026-10-01T00:00:00Z': '2026-10-01T00:00:00Z' } };
    const s = pending([fix], state, { now }).after([fix]);
    expect(s.sent).toEqual({ [noteKey(fix)]: fix.at });
  });
});

describe('Bot API', () => {
  it('posts to the topic of each message', async () => {
    const bot = fakeBot();
    const { messages } = render([returned, ready], tasks, { lang: 'ru' });
    const done: string[] = [];
    await send('T', { chat: -100, topics: { tests: 7 } }, messages, { fetch: bot.fetch, done: (m) => done.push(m.topic) });
    expect(bot.calls.map((c) => [c.params.chat_id, c.params.message_thread_id, c.params.parse_mode])).toEqual([
      [-100, 7, 'HTML'],
      [-100, undefined, 'HTML'],
    ]);
    expect(done).toEqual(['tests', 'production']);
  });

  it('waits when Telegram asks to slow down and explains a bad token', async () => {
    let first = true;
    const waits: number[] = [];
    const bot = fakeBot({
      sendMessage: () => {
        if (!first) return { message_id: 1 };
        first = false;
        return { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 3 } };
      },
      getMe: () => ({ ok: false, error_code: 401, description: 'Unauthorized' }),
    });
    const sleep = async (ms: number) => void waits.push(ms);
    expect(await tg('T', 'sendMessage', {}, { fetch: bot.fetch, sleep })).toEqual({ message_id: 1 });
    expect(waits).toEqual([3000]);
    await expect(tg('T', 'getMe', {}, { fetch: bot.fetch })).rejects.toThrow(/token is wrong/);
  });

  it('finds the group the bot was added to and makes the missing topics', async () => {
    let thread = 10;
    const bot = fakeBot({
      getMe: () => ({ id: 1, username: 'ship_bot' }),
      getUpdates: () => [
        { update_id: 1, my_chat_member: { chat: { id: -200, type: 'supergroup', title: 'Old' }, new_chat_member: { status: 'member' } } },
        { update_id: 2, my_chat_member: { chat: { id: -200, type: 'supergroup', title: 'Old' }, new_chat_member: { status: 'left' } } },
        {
          update_id: 3,
          my_chat_member: { chat: { id: -100, type: 'supergroup', title: 'Team' }, new_chat_member: { status: 'administrator' } },
        },
        { update_id: 4, message: { chat: { id: 5, type: 'private' } } },
      ],
      getChat: (p) => ({ id: p.chat_id, title: 'Team', is_forum: true }),
      getChatMember: () => ({ status: 'administrator', can_manage_topics: true }),
      createForumTopic: () => ({ message_thread_id: ++thread }),
    });
    const found = await findGroups('T', { fetch: bot.fetch });
    expect(found).toEqual({ bot: 'ship_bot', groups: [{ id: -100, title: 'Team', forum: true, admin: true, canTopics: true }] });
    // updates are read, not confirmed: no offset
    expect(bot.calls.find((c) => c.method === 'getUpdates')!.params.offset).toBeUndefined();

    const topics = await createTopics('T', -100, 'ru', { fetch: bot.fetch, have: { staging: 3 } });
    expect(topics).toEqual({ staging: 3, production: 11, tests: 12 });
    expect(bot.calls.filter((c) => c.method === 'createForumTopic').map((c) => c.params.name)).toEqual(['Прод', 'Тесты']);
  });
});
