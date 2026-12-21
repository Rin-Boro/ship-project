import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const cli = new URL('../dist/cli.js', import.meta.url);
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

describe('cli', () => {
  it('prints its version', () => {
    const out = execFileSync(process.execPath, [cli.pathname.replace(/^\/(\w:)/, '$1'), '--version'], { encoding: 'utf8' });
    expect(out).toContain(pkg.version);
  });
});
