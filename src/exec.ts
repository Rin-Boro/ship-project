import { spawn } from 'node:child_process';

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

// git and gh are real exes on Windows too: no shell, no quoting problems
export function run(cmd: string, args: string[], opts: { cwd: string; timeout?: number }): Promise<ExecResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (res: ExecResult) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve(res);
    };
    let child;
    try {
      child = spawn(cmd, args, { cwd: opts.cwd, windowsHide: true, env: { ...process.env, LC_ALL: 'C', GIT_PAGER: 'cat' } });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err) });
      return;
    }
    const timer = opts.timeout
      ? setTimeout(() => {
          child.kill('SIGKILL');
          finish({ code: -1, stdout, stderr: `${stderr}\ntimed out after ${opts.timeout}ms` });
        }, opts.timeout)
      : null;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => (stdout += d));
    child.stderr.on('data', (d: string) => (stderr += d));
    child.on('error', (err) => finish({ code: -1, stdout, stderr: stderr + String(err) }));
    child.on('close', (code) => finish({ code: code ?? -1, stdout, stderr }));
  });
}
