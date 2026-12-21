import { describe, expect, it } from 'vitest';
import type { TaskState } from '../src/core/index.js';
import { parseProject, syncProject } from '../src/sinks/projects.js';

// a tiny GitHub Projects in memory, answering the queries the sync sends
function fakeGitHub() {
  let seq = 0;
  const state = {
    options: [
      { id: 'o-todo', name: 'Todo', color: 'GRAY', description: '' },
      { id: 'o-work', name: 'В работе', color: 'BLUE', description: 'old' },
    ],
    items: [
      { id: 'i1', key: 'acme/web#45', value: 'Todo' as string | undefined },
      { id: 'i2', key: 'acme/web#200', value: 'Todo' as string | undefined },
    ],
    mutations: [] as string[],
  };
  const fetch = (async (_url: string, init: { body: string }) => {
    const { query, variables } = JSON.parse(init.body);
    const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ data }) });
    if (/^\s*mutation/.test(query)) state.mutations.push(/\{\s*(\w+)\(/.exec(query.replace(/^\s*mutation[^{]*/, ''))![1]);
    if (query.includes('repositoryOwner(login: $owner)'))
      return ok({
        repositoryOwner: {
          projectV2: {
            id: 'P1',
            title: 'Web',
            url: 'https://github.com/orgs/acme/projects/3',
            field: { id: 'F1', name: 'Status', options: state.options },
            items: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: state.items.map((i) => {
                const [repo, n] = i.key.split('#');
                return {
                  id: i.id,
                  content: { number: Number(n), repository: { nameWithOwner: repo } },
                  fieldValueByName: i.value ? { name: i.value } : null,
                };
              }),
            },
          },
        },
      });
    if (query.includes('updateProjectV2Field(')) {
      state.options = variables.options.map((o: any) => ({ ...o, id: o.id ?? `o${++seq}` }));
      return ok({ updateProjectV2Field: { projectV2Field: { id: 'F1', options: state.options } } });
    }
    if (query.includes('issueOrPullRequest')) {
      const out: Record<string, unknown> = {};
      for (const m of query.matchAll(/(t\d+): repository\(owner: "([^"]+)", name: "([^"]+)"\) \{ issueOrPullRequest\(number: (\d+)\)/g))
        out[m[1]] = { issueOrPullRequest: { id: `N:${m[2]}/${m[3]}#${m[4]}` } };
      return ok(out);
    }
    if (query.includes('addProjectV2ItemById')) {
      const item = { id: `i${++seq}`, key: variables.c.slice(2), value: undefined };
      state.items.push(item);
      return ok({ addProjectV2ItemById: { item: { id: item.id } } });
    }
    if (query.includes('updateProjectV2ItemFieldValue')) {
      const item = state.items.find((i) => i.id === variables.i)!;
      item.value = state.options.find((o) => o.id === variables.o)!.name;
      return ok({ updateProjectV2ItemFieldValue: { projectV2Item: { id: item.id } } });
    }
    throw new Error(`unexpected query ${query}`);
  }) as unknown as typeof globalThis.fetch;
  return { state, fetch };
}

const now = Date.parse('2026-12-21T12:00:00Z');
const task = (id: string, column: string, since = '2026-12-20T10:00:00Z'): TaskState => ({
  id,
  column,
  since,
  history: [],
  returns: 0,
  commits: {},
  pulls: [],
  dependsOn: [],
});
const columns = [
  { id: 'progress', label: 'В работе' },
  { id: 'merged', label: 'Смерджено в main, но не на стейдже' },
  { id: 'ready', label: 'Готово к релизу' },
  { id: 'production', label: 'На проде' },
  { id: 'done', label: 'Завершено' },
];
const tasks = [
  task('acme/web#45', 'ready'),
  task('acme/web#46', 'progress'),
  task('acme/web#9', 'done', '2026-10-01T10:00:00Z'),
  task('acme/web#10', 'done'),
];

describe('GitHub Projects', () => {
  it('understands board links', () => {
    expect(parseProject('https://github.com/orgs/acme/projects/3')).toEqual({ owner: 'acme', number: 3 });
    expect(parseProject('https://github.com/users/ann/projects/12/views/1')).toEqual({ owner: 'ann', number: 12 });
    expect(parseProject('acme/3')).toEqual({ owner: 'acme', number: 3 });
    expect(parseProject('nonsense')).toBeUndefined();
  });

  it('says what would change and writes nothing in dry mode', async () => {
    const gh = fakeGitHub();
    const r = await syncProject({ owner: 'acme', number: 3 }, tasks, columns, { token: 't', fetch: gh.fetch, dry: true, now });
    expect(gh.state.mutations).toEqual([]);
    expect(r.options).toEqual(['Смерджено в main, но не на стейдже', 'Готово к релизу', 'На проде', 'Завершено']);
    expect(r.changes).toEqual([
      { task: 'acme/web#45', from: 'Todo', to: 'Готово к релизу', added: false },
      { task: 'acme/web#46', to: 'В работе', added: true },
      { task: 'acme/web#10', to: 'Завершено', added: true },
    ]);
  });

  it('adds the columns, keeps the old options, moves and creates cards, leaves the backlog alone', async () => {
    const gh = fakeGitHub();
    const r = await syncProject({ owner: 'acme', number: 3 }, tasks, columns, { token: 't', fetch: gh.fetch, now });
    expect(gh.state.options.map((o) => o.name)).toEqual([...columns.map((c) => c.label), 'Todo']);
    // the existing option kept its id, so cards already in it stay there
    expect(gh.state.options.find((o) => o.name === 'В работе')).toMatchObject({ id: 'o-work', description: 'old' });
    const value = (key: string) => gh.state.items.find((i) => i.key === key)?.value;
    expect(value('acme/web#45')).toBe('Готово к релизу');
    expect(value('acme/web#46')).toBe('В работе');
    expect(value('acme/web#10')).toBe('Завершено');
    expect(value('acme/web#200')).toBe('Todo');
    expect(value('acme/web#9')).toBeUndefined();
    expect(r.changes).toHaveLength(3);

    // a second run finds everything in place
    const again = await syncProject({ owner: 'acme', number: 3 }, tasks, columns, { token: 't', fetch: gh.fetch, now });
    expect(again.changes).toEqual([]);
    expect(again.options).toEqual([]);
  });
});
