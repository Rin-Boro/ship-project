import type { Commit, PullRequest, TaskId } from './types.js';

const REF = /(?:\b([\w.-]+\/[\w.-]+))?#(\d+)\b/g;
// in a description, "#12" alone is often just a mention; these words mean the PR does the task
const BODY_REF =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?|part of|tasks?|issues?)\b:?\s+((?:[\w.-]+\/[\w.-]+)?#\d+(?:\s*(?:,|and|и)\s*(?:[\w.-]+\/[\w.-]+)?#\d+)*)/gi;
const BRANCH = /(?:^|\/)(?:task|issue|gh|t)?[-_]?(\d+)(?=[-_/]|$)/i;

export function taskId(repo: string, n: number | string, owner?: string, taskRepo?: string): TaskId {
  return `${owner ?? taskRepo ?? repo}#${n}`;
}

function refsIn(text: string, repo: string, taskRepo?: string): TaskId[] {
  const out: TaskId[] = [];
  for (const m of text.matchAll(REF)) out.push(taskId(repo, m[2], m[1], taskRepo));
  return out;
}

/** The PR number a merge left in the message: "Merge pull request #12 from …" or a squash "Title (#12)". */
export function prOfMessage(message: string): number | undefined {
  const first = message.split('\n')[0];
  const m = /^Merge pull request #(\d+)\b/.exec(first) || /\(#(\d+)\)\s*$/.exec(first);
  return m ? Number(m[1]) : undefined;
}

export function commitRefs(c: Commit, taskRepo?: string): TaskId[] {
  // the PR number in a merge message is the PR, not a task
  const text = c.message.replace(/^Merge pull request #\d+ from \S+/, '').replace(/^(.*)\(#\d+\)[ \t]*$/m, '$1');
  return [...new Set(refsIn(text, c.repo, taskRepo))];
}

export function pullRefs(p: PullRequest, taskRepo?: string): TaskId[] {
  const out = [...(p.tasks ?? []), ...refsIn(p.title, p.repo, taskRepo)];
  for (const m of (p.body ?? '').matchAll(BODY_REF)) out.push(...refsIn(m[1], p.repo, taskRepo));
  const b = BRANCH.exec(p.branch);
  if (b) out.push(taskId(p.repo, b[1], undefined, taskRepo));
  return [...new Set(out)];
}
