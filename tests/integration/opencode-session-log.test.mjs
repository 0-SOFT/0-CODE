import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { SafetyGuard } from '../../core/backends/project-opencode-plugin.mjs';
import { saveSessionLog } from '../../core/session-log.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installProject } from '../../core/project-installation.mjs';
import { loadProjectConfig } from '../../core/project-config.mjs';
import { PROJECT_MODULES } from '../../core/project-modules.mjs';
import { saveOpenCodeSessionLog, saveOpenCodeTurnLog } from '../../core/engine-session-log.mjs';
import { cleanupTempDir } from '../helpers/index.mjs';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const scratch = join(dirname(repo.replace(/[\\/]$/, '')), 'scratch', 'tmp');
mkdirSync(scratch, { recursive: true });

function fixture(t) {
  const root = mkdtempSync(join(scratch, 'oc-log-'));
  t.after(() => cleanupTempDir(root));
  installProject(root, { config: { engines: ['opencode'], language: 'ru', guard: { mode: 'allow-all' },
    modules: { ...Object.fromEntries(Object.keys(PROJECT_MODULES).map(id => [id, false])), session_logs: true },
    documents: { state: { path: 'work/status.md' }, logs: { path: 'history/sessions', name: '<id>-<date>.jsonl' } } } });
  return root;
}
const env = root => ({ ...process.env, CLAUDE_PROJECT_DIR: root });

test('idle fetches the selected session and a failed refresh preserves its log', async t => {
  const root = fixture(t), calls = [];
  const client = { session: { async messages(request) {
    calls.push(request);
    if (calls.length > 1) throw new Error('offline');
    return { data: [{ info: { role: 'assistant' }, parts: [{ type: 'text', text: 'saved reply' }] }] };
  } } };
  const plugin = await SafetyGuard({ directory: root, client });
  const idle = { event: { type: 'session.idle', properties: { sessionID: 'oc-idle' } } };
  await plugin.event({ event: { type: 'session.created' } });
  await plugin.event(idle);
  assert.deepEqual(calls, [{ path: { id: 'oc-idle' }, query: { directory: root } }]);
  const logs = join(root, 'history/sessions');
  const file = join(logs, readdirSync(logs).find(name => name.endsWith('.jsonl')));
  const original = readFileSync(file, 'utf8');
  assert.match(original, /saved reply/);
  await plugin.event(idle);
  assert.equal(calls.length, 2);
  assert.equal(readFileSync(file, 'utf8'), original);
});

test('Claude shared writer retains raw lines and rotates only marked pairs', async t => {
  const root = fixture(t), source = join(root, 'input.jsonl');
  const raw = [
    { type: 'user', message: { content: [{ type: 'text', text: 'question' }] } },
    { type: 'assistant', content: [{ type: 'tool_use', name: 'Read', input: { file: 'sample' } }] },
    { type: 'tool_result', content: 'answer' },
  ].map(row => JSON.stringify(row)).join('\r\n') + '\r\n{';
  writeFileSync(source, raw);
  const save = session_id => saveSessionLog({ session_id, transcript_path: source }, { env: env(root) });
  const old = await save('previous');
  assert.equal(readFileSync(old.transcript, 'utf8'), raw);
  const summary = readFileSync(old.summary, 'utf8');
  assert.match(summary, /question[\s\S]*Read[\s\S]*answer/);
  assert.doesNotMatch(summary, /^- [^\n]+: claude$/mi);
  const foreign = join(dirname(old.summary), 'personal.summary.md');
  writeFileSync(foreign, 'personal');
  for (const file of [foreign, old.summary]) utimesSync(file, 1000000000, 1000000000);
  await save('current');
  assert.equal(existsSync(old.summary), false);
  assert.equal(existsSync(old.transcript), false);
  assert.equal(readFileSync(foreign, 'utf8'), 'personal');
});

test('saveOpenCodeSessionLog stores the fetched messages and a marked summary', t => {
  const root = fixture(t);
  const messages = [
    { info: { role: 'user' }, parts: [{ type: 'text', text: '\u0441\u0434\u0435\u043b\u0430\u0439' }] },
    { info: { role: 'assistant' }, parts: [
      { type: 'text', text: '\u0433\u043e\u0442\u043e\u0432\u043e' },
      { type: 'tool', tool: 'bash', state: { status: 'completed', input: { command: 'ls' }, output: 'file.txt' } }] },
  ];
  const result = saveOpenCodeSessionLog({ sessionID: 'oc-1', messages, cwd: root, env: env(root) });
  assert.ok(result);
  const logs = join(root, 'history/sessions');
  const jsonl = readdirSync(logs).filter(name => name.startsWith('opencode-oc-1-') && name.endsWith('.jsonl'));
  assert.equal(jsonl.length, 1);
  const summary = readFileSync(join(logs, jsonl[0].replace(/\.jsonl$/, '') + '.summary.md'), 'utf8');
  assert.match(summary, /<!-- 0-CODE session log -->/);
  assert.match(summary, /\u0414\u0432\u0438\u0436\u043e\u043a: opencode/);
  assert.match(summary, /\u0433\u043e\u0442\u043e\u0432\u043e/);
  assert.match(summary, /bash/);
});

test('saveOpenCodeTurnLog reconstructs a transcript from supervisor events', t => {
  const root = fixture(t);
  const project = loadProjectConfig({ projectDir: root, env: env(root) });
  const raw = [{ type: 'text', part: { text: '\u043e\u0442\u0432\u0435\u0442' } },
    { type: 'tool', part: { tool: 'bash', state: { input: { command: 'ls' }, output: 'ok' } } }];
  const result = saveOpenCodeTurnLog({ project, sessionID: 'oc-2', raw });
  assert.ok(result);
  const logs = join(root, 'history/sessions');
  assert.equal(readdirSync(logs).filter(name => name.startsWith('opencode-oc-2-') && name.endsWith('.jsonl')).length, 1);
});
