import type { TaskState } from '../core/types.js';

export interface ProjectRef {
  owner: string;
  number: number;
}

/** https://github.com/orgs/acme/projects/3, https://github.com/users/ann/projects/1 or acme/3 */
export function parseProject(s: string): ProjectRef | undefined {
  const m = /github\.com\/(?:orgs|users)\/([^/]+)\/projects\/(\d+)/.exec(s) || /^([\w.-]+)\/(\d+)$/.exec(s.trim());
  return m ? { owner: m[1], number: Number(m[2]) } : undefined;
}

export interface Column {
  id: string;
  label: string;
}

export interface SyncOptions {
  token: string;
  /** the single-select field the board view groups by */
  field?: string;
  /** write nothing, only say what would change */
  dry?: boolean;
  /** done tasks older than this aren't added to the board; ones already there are still moved */
  keepDoneDays?: number;
  now?: number;
  fetch?: typeof fetch;
  api?: string;
}

export interface SyncChange {
  task: string;
  from?: string;
  to: string;
  /** the card had to be created */
  added: boolean;
}

export interface SyncResult {
  project: string;
  url?: string;
  /** options added to the field */
  options: string[];
  changes: SyncChange[];
  warnings: string[];
}

type Color = 'GRAY' | 'BLUE' | 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' | 'PINK' | 'PURPLE';
const COLORS: Record<string, Color> = { progress: 'BLUE', merged: 'GRAY', ready: 'PURPLE', done: 'GRAY' };
const colorOf = (id: string, prod: string): Color => COLORS[id] ?? (id === prod ? 'GREEN' : id.includes(':') ? 'ORANGE' : 'YELLOW');

interface Option {
  id: string;
  name: string;
  color: Color;
  description: string;
}
interface Item {
  id: string;
  key?: string;
  value?: string;
}

export function gql(opts: Pick<SyncOptions, 'token' | 'fetch' | 'api'>) {
  return async <T = any>(query: string, variables: Record<string, unknown> = {}): Promise<T> => {
    const res = await (opts.fetch ?? fetch)(opts.api ?? 'https://api.github.com/graphql', {
      method: 'POST',
      headers: { authorization: `bearer ${opts.token}`, 'content-type': 'application/json', 'user-agent': 'ship-project' },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const json = (await res.json()) as { data?: T; errors?: { message: string; type?: string }[] };
    if (json.errors?.length) {
      const msg = json.errors.map((e) => e.message).join('; ');
      // the default gh token can't touch projects
      if (/scope|INSUFFICIENT/i.test(msg) || json.errors.some((e) => e.type === 'INSUFFICIENT_SCOPES'))
        throw new Error(`${msg}\nThe token needs the "project" scope: gh auth refresh -s project`);
      throw new Error(msg);
    }
    return json.data as T;
  };
}

const PROJECT = `
query($owner: String!, $number: Int!, $field: String!, $after: String) {
  repositoryOwner(login: $owner) {
    ... on User { projectV2(number: $number) { ...P } }
    ... on Organization { projectV2(number: $number) { ...P } }
  }
}
fragment P on ProjectV2 {
  id title url
  field(name: $field) { ... on ProjectV2SingleSelectField { id name options { id name color description } } }
  items(first: 100, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id
      content {
        ... on Issue { number repository { nameWithOwner } }
        ... on PullRequest { number repository { nameWithOwner } }
      }
      fieldValueByName(name: $field) { ... on ProjectV2ItemFieldSingleSelectValue { name } }
    }
  }
}`;

/**
 * Puts every task in its column on a GitHub Projects board.
 * Only cards of tasks the core knows are touched: a backlog someone keeps by hand stays as it is.
 */
export async function syncProject(ref: ProjectRef, tasks: TaskState[], columns: Column[], opts: SyncOptions): Promise<SyncResult> {
  const q = gql(opts);
  const fieldName = opts.field ?? 'Status';
  const warnings: string[] = [];
  const now = opts.now ?? Date.now();

  // the project and every card on it
  let project: { id: string; title: string; url: string; field: { id: string; options: Option[] } | null } | undefined;
  const items: Item[] = [];
  let after: string | undefined;
  do {
    const data = await q<{ repositoryOwner: { projectV2: any } | null }>(PROJECT, {
      owner: ref.owner,
      number: ref.number,
      field: fieldName,
      after,
    });
    const p = data.repositoryOwner?.projectV2;
    if (!p) throw new Error(`No project ${ref.owner}/${ref.number}, or no access to it`);
    project ??= { id: p.id, title: p.title, url: p.url, field: p.field?.id ? p.field : null };
    for (const n of p.items.nodes)
      items.push({
        id: n.id,
        key: n.content?.repository ? `${n.content.repository.nameWithOwner}#${n.content.number}` : undefined,
        value: n.fieldValueByName?.name,
      });
    after = p.items.pageInfo.hasNextPage ? p.items.pageInfo.endCursor : undefined;
  } while (after);
  if (!project) throw new Error('unreachable');

  // the columns as options of the field, keeping whatever options people already use
  const prod = columns[columns.length - 2]?.id ?? '';
  const existing = project.field?.options ?? [];
  const missing = columns.filter((c) => !existing.some((o) => o.name === c.label));
  let options = existing;
  if (missing.length && !opts.dry) {
    const wanted = [
      ...columns.map((c) => {
        const o = existing.find((x) => x.name === c.label);
        return o
          ? { id: o.id, name: o.name, color: o.color, description: o.description ?? '' }
          : { name: c.label, color: colorOf(c.id, prod), description: '' };
      }),
      ...existing
        .filter((o) => !columns.some((c) => c.label === o.name))
        .map((o) => ({ id: o.id, name: o.name, color: o.color, description: o.description ?? '' })),
    ];
    if (project.field) {
      const d = await q(
        `mutation($id: ID!, $options: [ProjectV2SingleSelectFieldOptionInput!]) {
          updateProjectV2Field(input: {fieldId: $id, singleSelectOptions: $options}) { projectV2Field { ... on ProjectV2SingleSelectField { id options { id name color description } } } }
        }`,
        { id: project.field.id, options: wanted },
      );
      options = d.updateProjectV2Field.projectV2Field.options;
    } else {
      const d = await q(
        `mutation($project: ID!, $name: String!, $options: [ProjectV2SingleSelectFieldOptionInput!]) {
          createProjectV2Field(input: {projectId: $project, dataType: SINGLE_SELECT, name: $name, singleSelectOptions: $options}) { projectV2Field { ... on ProjectV2SingleSelectField { id options { id name color description } } } }
        }`,
        { project: project.id, name: fieldName, options: wanted },
      );
      project.field = d.createProjectV2Field.projectV2Field;
      options = project.field!.options;
    }
  }
  const optionId = (label: string) => options.find((o) => o.name === label)?.id;

  // which cards to put where
  const label = new Map(columns.map((c) => [c.id, c.label]));
  const byKey = new Map(items.filter((i) => i.key).map((i) => [i.key!, i]));
  const changes: (SyncChange & { item?: Item })[] = [];
  for (const t of tasks) {
    const to = label.get(t.column);
    if (!to) continue;
    const item = byKey.get(t.id);
    if (item) {
      if (item.value !== to) changes.push({ task: t.id, from: item.value, to, added: false, item });
      continue;
    }
    // years of finished work don't belong on a fresh board
    if (t.column === 'done' && now - Date.parse(t.since) > (opts.keepDoneDays ?? 14) * 86_400_000) continue;
    changes.push({ task: t.id, to, added: true });
  }
  const result: SyncResult = { project: project.title, url: project.url, options: missing.map((c) => c.label), changes: [], warnings };
  if (opts.dry) {
    result.changes = changes.map((c) => ({ task: c.task, ...(c.from !== undefined && { from: c.from }), to: c.to, added: c.added }));
    return result;
  }

  // new cards need the node id of their issue or PR; fifty at a time
  const toAdd = changes.filter((c) => c.added);
  const nodeIds = new Map<string, string>();
  for (let i = 0; i < toAdd.length; i += 50) {
    const chunk = toAdd.slice(i, i + 50);
    const parts = chunk.map((c, j) => {
      const [repo, n] = c.task.split('#');
      const [owner, name] = repo.split('/');
      return `t${j}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { issueOrPullRequest(number: ${Number(n)}) { ... on Issue { id } ... on PullRequest { id } } }`;
    });
    const d = await q<Record<string, { issueOrPullRequest: { id: string } | null } | null>>(`query { ${parts.join('\n')} }`).catch(
      (err: Error) => {
        warnings.push(err.message);
        return {} as Record<string, null>;
      },
    );
    chunk.forEach((c, j) => {
      const id = d[`t${j}`]?.issueOrPullRequest?.id;
      if (id) nodeIds.set(c.task, id);
    });
  }

  for (const c of changes) {
    const option = optionId(c.to);
    if (!option) {
      warnings.push(`no option "${c.to}" in ${fieldName}`);
      continue;
    }
    let itemId = c.item?.id;
    if (!itemId) {
      const content = nodeIds.get(c.task);
      if (!content) {
        // a task id that isn't an issue or PR of a repo, like one from a hand-written facts file
        warnings.push(`${c.task}: no such issue or pull request`);
        continue;
      }
      const d = await q(`mutation($p: ID!, $c: ID!) { addProjectV2ItemById(input: {projectId: $p, contentId: $c}) { item { id } } }`, {
        p: project.id,
        c: content,
      });
      itemId = d.addProjectV2ItemById.item.id as string;
    }
    await q(
      `mutation($p: ID!, $i: ID!, $f: ID!, $o: String!) {
        updateProjectV2ItemFieldValue(input: {projectId: $p, itemId: $i, fieldId: $f, value: {singleSelectOptionId: $o}}) { projectV2Item { id } }
      }`,
      { p: project.id, i: itemId, f: project.field!.id, o: option },
    );
    result.changes.push({ task: c.task, from: c.from, to: c.to, added: c.added });
  }
  return result;
}

/** A new board for the product, linked to its repos, so it shows up on their Projects tab. */
export async function createProject(
  owner: string,
  title: string,
  repos: string[],
  opts: Pick<SyncOptions, 'token' | 'fetch' | 'api'>,
): Promise<{ ref: ProjectRef; url: string }> {
  const q = gql(opts);
  const o = await q<{ repositoryOwner: { id: string; login: string } | null }>(
    `query($l: String!) { repositoryOwner(login: $l) { id login } }`,
    { l: owner },
  );
  if (!o.repositoryOwner) throw new Error(`No user or organization ${owner}`);
  const d = await q(`mutation($o: ID!, $t: String!) { createProjectV2(input: {ownerId: $o, title: $t}) { projectV2 { id number url } } }`, {
    o: o.repositoryOwner.id,
    t: title,
  });
  const p = d.createProjectV2.projectV2;
  for (const r of repos) {
    const [ro, rn] = r.split('/');
    const rd = await q<{ repository: { id: string } | null }>(
      `query($o: String!, $n: String!) { repository(owner: $o, name: $n) { id } }`,
      { o: ro, n: rn },
    );
    if (rd.repository)
      await q(`mutation($p: ID!, $r: ID!) { linkProjectV2ToRepository(input: {projectId: $p, repositoryId: $r}) { repository { id } } }`, {
        p: p.id,
        r: rd.repository.id,
      });
  }
  return { ref: { owner: o.repositoryOwner.login, number: p.number }, url: p.url };
}
