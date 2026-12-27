// Run the production Worker against a fresh local D1 with fictional episodes.
// --local keeps every binding on this machine, so no Cloudflare login is needed.
import { execFileSync, spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { appURL } from './app-url.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const state = '.wrangler/e2e';
const { hostname, port } = new URL(appURL);
const local = ['--local', '--persist-to', state];
const options = {
  cwd: root,
  stdio: 'inherit',
  // CI=1 skips confirmation prompts, which would wait forever here.
  env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
};
const d1 = (...args) =>
  execFileSync('npx', ['wrangler', 'd1', ...args, ...local], options);

rmSync(root + state, { recursive: true, force: true });
d1('migrations', 'apply', 'primer-english');
d1('execute', 'primer-english', '--file', 'tests/app-seed.sql');
const server = spawn(
  'npx',
  ['wrangler', 'dev', ...local, '--ip', hostname, '--port', port, '--var', 'LOCAL_DEV:yes'],
  options,
);
server.on('exit', (code) => process.exit(code ?? 1));
