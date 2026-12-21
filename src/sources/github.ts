import { pullRefs, taskId } from '../core/refs.js';
import type { Deploy, PullRequest, Signal, SignalKind, Task, TaskId } from '../core/types.js';
import { run } from '../exec.js';

export interface GitHubOptions {
  token: string;
  /** board environments; the last is production */
  envs: string[];
  /** GitHub environment name → board env, for names the guess gets wrong */
  environments?: Record<string, string>;
  taskRepo?: string;
  fetch?: typeof fetch;
  api?: string;
}

export interface GitHubFacts {
  pulls: PullRequest[];
  tasks: Task[];
  deploys: Deploy[];
  signals: Signal[];
  warnings: string[];
}

export async function githubToken(cwd: string): Promise<string | undefined> {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN;
  // someone with the GitHub CLI is already logged in; no need to ask for anything
  const r = await run('gh', ['auth', 'token'], { cwd, timeout: 10_000 });
  return r.code === 0 ? r.stdout.trim() || undefined : undefined;
}

const QUERY = `
query($owner: String!, $name: String!, $deps: Boolean!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    pullRequests(first: 100, orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes {
        number title body headRefName baseRefName createdAt mergedAt closedAt
        author { login }
        mergeCommit { oid }
        closingIssuesReferences(first: 10) { nodes { number repository { nameWithOwner } } }
        comments(last: 30) { nodes { author { login } createdAt body } }
      }
    }
    issues(first: 100, orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes {
        number title body closedAt
        assignees(first: 1) { nodes { login } }
        blockedBy(first: 20) @include(if: $deps) { nodes { number repository { nameWithOwner } } }
        comments(last: 30) { nodes { author { login } createdAt body } }
      }
    }
    deployments(first: 100, orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes { environment commitOid createdAt latestStatus { state createdAt } }
    }
  }
}`;

interface Ref {
  number: number;
  repository: { nameWithOwner: string };
}
interface Comment {
  author: { login: string } | null;
  createdAt: string;
  body: string;
}

// what people type in a comment; the rest of the line after "return" is the note
const COMMANDS: [RegExp, SignalKind][] = [
  [/^\/(?:checked|check|проверил[аи]?|проверено)(?=\s|$)[ \t]*(.*)$/im, 'checked'],
  [/^\/(?:ok|approved?|ок|принято|принял[аи]?)(?=\s|$)[ \t]*(.*)$/im, 'approved'],
  [/^\/(?:return|back|вернуть|вернул[аи]?|доработать)(?=\s|$)[ \t]*(.*)$/im, 'returned'],
];

export function commandsIn(body: string): { kind: SignalKind; note?: string }[] {
  const out: { kind: SignalKind; note?: string }[] = [];
  for (const [re, kind] of COMMANDS) {
    const m = re.exec(body);
    if (m) out.push({ kind, ...(m[1]?.trim() && { note: m[1].trim() }) });
  }
  return out;
}

// written by hand when there's no "blocked by" link: "Depends on #73", "Зависит от #73"
const DEPENDS =
  /(?<!\p{L})(?:depends on|blocked by|requires|зависит от|блокируется|ждёт|ждет)\s+((?:[\w.-]+\/[\w.-]+)?#\d+(?:\s*(?:,|and|и)\s*(?:[\w.-]+\/[\w.-]+)?#\d+)*)/giu;

export function dependsIn(body: string, repo: string, taskRepo?: string): TaskId[] {
  const out: TaskId[] = [];
  for (const m of body.matchAll(DEPENDS))
    for (const r of m[1].matchAll(/(?:([\w.-]+\/[\w.-]+))?#(\d+)/g)) out.push(taskId(repo, r[2], r[1], taskRepo));
  return out;
}

/** Vercel says "Production" and "Preview", Netlify "production", others "prod-eu": a guess that covers most of it. */
export function boardEnv(name: string, envs: string[], map?: Record<string, string>): string | undefined {
  if (map?.[name]) return map[name];
  const n = name.toLowerCase();
  const prod = envs[envs.length - 1];
  const gate = envs.length > 1 ? envs[envs.length - 2] : undefined;
  if (envs.includes(n)) return n;
  if (/prod|live/.test(n)) return prod;
  // previews are built from every branch; they say nothing about main
  if (/preview/.test(n)) return undefined;
  if (gate && /stag|uat|qa|test|pre/.test(n)) return gate;
  return undefined;
}

export async function githubFacts(owner: string, name: string, opts: GitHubOptions): Promise<GitHubFacts> {
  const repo = `${owner}/${name}`;
  const warnings: string[] = [];
  const call = async (deps: boolean) => {
    const res = await (opts.fetch ?? fetch)(opts.api ?? 'https://api.github.com/graphql', {
      method: 'POST',
      headers: { authorization: `bearer ${opts.token}`, 'content-type': 'application/json', 'user-agent': 'ship-project' },
      body: JSON.stringify({ query: QUERY, variables: { owner, name, deps } }),
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${repo}`);
    return (await res.json()) as { data?: { repository: any }; errors?: { message: string }[] };
  };
  let json = await call(true);
  // GitHub Enterprise without issue dependencies: ask again without them
  if (json.errors?.some((e) => /blockedBy/.test(e.message))) json = await call(false);
  if (!json.data?.repository) throw new Error(`GitHub: ${json.errors?.map((e) => e.message).join('; ') || `no access to ${repo}`}`);
  const r = json.data.repository;
  const main = r.defaultBranchRef?.name ?? 'main';

  const refId = (x: Ref) => taskId(repo, x.number, x.repository.nameWithOwner);
  const signals: Signal[] = [];
  const signalsFrom = (comments: Comment[], tasks: TaskId[]) => {
    for (const c of comments)
      for (const cmd of commandsIn(c.body))
        for (const task of tasks)
          signals.push({ task, kind: cmd.kind, at: c.createdAt, by: c.author?.login, ...(cmd.note && { note: cmd.note }) });
  };

  const pulls: PullRequest[] = [];
  for (const p of r.pullRequests.nodes) {
    // a PR into another branch isn't on its way to production yet
    if (p.baseRefName !== main) continue;
    const pull: PullRequest = {
      repo,
      number: p.number,
      title: p.title,
      branch: p.headRefName,
      body: p.body ?? undefined,
      author: p.author?.login,
      openedAt: p.createdAt,
      mergedAt: p.mergedAt ?? undefined,
      closedAt: p.closedAt ?? undefined,
      mergeSha: p.mergeCommit?.oid,
      tasks: p.closingIssuesReferences.nodes.map(refId),
    };
    pulls.push(pull);
    const tasks = pullRefs(pull, opts.taskRepo);
    signalsFrom(p.comments.nodes, tasks.length ? tasks : [taskId(repo, p.number)]);
  }

  const tasks: Task[] = [];
  for (const i of r.issues.nodes) {
    const id = taskId(repo, i.number);
    const dependsOn = [...new Set([...(i.blockedBy?.nodes ?? []).map(refId), ...dependsIn(i.body ?? '', repo, opts.taskRepo)])];
    tasks.push({
      id,
      title: i.title,
      assignee: i.assignees.nodes[0]?.login,
      ...(dependsOn.length && { dependsOn }),
      closedAt: i.closedAt ?? undefined,
    });
    signalsFrom(i.comments.nodes, [id]);
  }

  const deploys: Deploy[] = [];
  const unknown = new Set<string>();
  for (const d of r.deployments.nodes) {
    const env = boardEnv(d.environment, opts.envs, opts.environments);
    if (!env) {
      if (!/preview/i.test(d.environment)) unknown.add(d.environment);
      continue;
    }
    const state = d.latestStatus?.state;
    // inactive means a later deploy replaced it, so it did run
    if (state !== 'SUCCESS' && state !== 'INACTIVE') continue;
    deploys.push({ repo, env, sha: d.commitOid, at: state === 'SUCCESS' ? d.latestStatus.createdAt : d.createdAt });
  }
  if (unknown.size) warnings.push(`${repo}: environments ${[...unknown].join(', ')} don't match the board; map them in ship-project.json`);
  return { pulls, tasks, deploys, signals, warnings };
}
