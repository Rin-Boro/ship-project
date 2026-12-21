// What the core is fed. Adapters (git, GitHub, deploy hosts) turn the world into this;
// the core never touches the network, so everything here can be built by hand in a test.

/** `owner/repo#45` or `repo#45`: the same namespace GitHub uses for issues and pull requests. */
export type TaskId = string;

export interface Commit {
  repo: string;
  sha: string;
  /** when it landed on main: the merge time, not when it was written */
  at: string;
  message: string;
  author?: string;
  /** the pull request it came from, if known */
  pr?: number;
}

export interface Repo {
  name: string;
  /** first-parent history of the main branch, oldest first */
  main: Commit[];
}

export interface PullRequest {
  repo: string;
  number: number;
  title: string;
  branch: string;
  body?: string;
  author?: string;
  openedAt: string;
  mergedAt?: string;
  closedAt?: string;
  mergeSha?: string;
  /** tasks the host already links to it, like GitHub's "closes #45" */
  tasks?: TaskId[];
}

export interface Task {
  id: TaskId;
  title?: string;
  assignee?: string;
  /** tasks that have to reach production first, or together with this one */
  dependsOn?: TaskId[];
  closedAt?: string;
}

export interface Deploy {
  repo: string;
  env: string;
  sha: string;
  at: string;
  /** a failed deploy changes nothing */
  ok?: boolean;
}

/** The three things a machine can't know. */
export type SignalKind = 'checked' | 'approved' | 'returned';

export interface Signal {
  task: TaskId;
  kind: SignalKind;
  at: string;
  by?: string;
  note?: string;
}

export interface Facts {
  repos: Repo[];
  pulls?: PullRequest[];
  tasks?: Task[];
  deploys?: Deploy[];
  signals?: Signal[];
}

export interface Config {
  /** environments in the order code goes through them; the last one is production */
  envs: string[];
  /** sign-offs needed on the last environment before production, in order */
  checks: Exclude<SignalKind, 'returned'>[];
  /** where bare `#45` points when issues live in one repo and code in others */
  taskRepo?: string;
  /** a task in production this long without news counts as done */
  doneAfterDays?: number;
  /** how many days in a column is too long; `*` for the rest */
  slowDays?: Record<string, number>;
}

export interface Transition {
  column: string;
  at: string;
  /** what moved it */
  cause: 'pr-opened' | 'merged' | 'deployed' | 'checked' | 'approved' | 'returned' | 'closed' | 'pr-closed' | 'time';
  by?: string;
  note?: string;
}

export interface TaskState {
  id: TaskId;
  title?: string;
  /** who the task belongs to: the assignee, else whoever opened its first pull request */
  owner?: string;
  column: string;
  since: string;
  history: Transition[];
  /** how many times it came back */
  returns: number;
  /** last commit of the task per repo */
  commits: Record<string, string>;
  pulls: string[];
  dependsOn: TaskId[];
}
