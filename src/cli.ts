#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { cac } from 'cac';
import pc from 'picocolors';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

const cli = cac('ship-project');

cli.command('', 'Show where tasks are').action(() => {
  console.log(pc.dim('Nothing here yet. See https://github.com/Rin-Boro/ship-project'));
});

cli.help();
cli.version(version);
cli.parse();
