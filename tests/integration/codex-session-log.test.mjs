import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { installProject } from '../../core/project-installation.mjs';
import { PROJECT_MODULES } from '../../core/project-modules.mjs';
import { cleanupTempDir } from '../helpers/index.mjs';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const scratch = join(dirname(repo.replace(/[\\/]$/, '')), 'scratch', 'tmp');
mkdirSync(scratch, { recursive: true });

function fixture(t) {
  const root = mkdtempSync(join(scratch, 'codex-log-'));
  t.after(() => cleanupTempDir(root));
  installProject(root, { config: { engines: ['claude', 'codex'], language: 'ru', guard: { mode: 'allow-all' },
    modules: { ...Object.fromEntries(Object.keys(PROJECT_MODULES).map(id => [id, false])), session_logs: true },
    documents: { state: { path: 'work/status.md' }, logs: { path: 'history/sessions', name: '<id>-<date>.jsonl' } } } });
  return root;
}

const rollout = [
  { type: 'session_meta', payload: { creator_user_id: 'u', creator_account_id: 'a', session_id: 'cdx-xyz', cwd: '/p', cli_version: '0.162.1' } },
  { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '\u0441\u0434\u0435\u043b\u0430\u0439' }] } },
  { type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{"cmd":"ls"}', call_id: 'c1' } },
  { type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'file.txt' } },
  { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '\u0433\u043e\u0442\u043e\u0432\u043e' }] } },
].map(line => JSON.stringify(line)).join('\n') + '\n';

test('Codex SessionEnd hook stores a sanitised rollout and a marked summary in the logs role', t => {
  const root = fixture(t);
  const home = mkdtempSync(join(scratch, 'codex-home-'));
  t.after(() => cleanupTempDir(home));
  const dir = join(home, 'sessions', '2026', '12', '12');
  mkdirSync(dir, { recursive: true });
  const rolloutPath = join(dir, 'rollout-2026-12-12T00-00-00-cdx-xyz.jsonl');
  writeFileSync(rolloutPath, rollout);
  const env = { ...process.env, CLAUDE_PROJECT_DIR: root, CODEX_HOME: home };
  delete env.SAFETY_GUARD_MODE; delete env.SAFETY_GUARD_LOG;
  const payload = { session_id: 'cdx-xyz', cwd: root, hook_event_name: 'SessionEnd', transcript_path: rolloutPath };
  const saved = spawnSync(process.execPath, [join(root, '.0-code/hooks/save-codex-session-log.mjs')],
    { cwd: join(root, '.0-code'), env, encoding: 'utf8', input: JSON.stringify(payload), windowsHide: true });
  assert.equal(saved.status, 0, saved.stderr);
  assert.equal(saved.stderr, '');
  const logs = join(root, 'history/sessions');
  const jsonl = readdirSync(logs).filter(name => name.startsWith('codex-cdx-xyz-') && name.endsWith('.jsonl'));
  assert.equal(jsonl.length, 1);
  const stored = readFileSync(join(logs, jsonl[0]), 'utf8');
  assert.equal(stored.includes('creator_user_id'), false);
  assert.match(stored, /cdx-xyz/);
  const summary = readFileSync(join(logs, jsonl[0].replace(/\.jsonl$/, '') + '.summary.md'), 'utf8');
  assert.match(summary, /<!-- 0-CODE session log -->/);
  assert.match(summary, /\u0414\u0432\u0438\u0436\u043e\u043a: codex/);
  assert.match(summary, /\u0433\u043e\u0442\u043e\u0432\u043e/);
  assert.match(summary, /shell/);
  assert.equal(existsSync(join(root, 'docs')), false);
});

test('Codex hook finds the rollout by id when the transcript path is absent', t => {
  const root = fixture(t);
  const home = mkdtempSync(join(scratch, 'codex-home-'));
  t.after(() => cleanupTempDir(home));
  const dir = join(home, 'sessions', '2026', '12', '12');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'rollout-2026-12-12T00-00-00-cdx-xyz.jsonl'), rollout);
  const env = { ...process.env, CLAUDE_PROJECT_DIR: root, CODEX_HOME: home };
  delete env.SAFETY_GUARD_MODE; delete env.SAFETY_GUARD_LOG;
  const saved = spawnSync(process.execPath, [join(root, '.0-code/hooks/save-codex-session-log.mjs')],
    { cwd: join(root, '.0-code'), env, encoding: 'utf8',
      input: JSON.stringify({ session_id: 'cdx-xyz', cwd: root, hook_event_name: 'SessionEnd' }), windowsHide: true });
  assert.equal(saved.status, 0, saved.stderr);
  const logs = join(root, 'history/sessions');
  assert.equal(readdirSync(logs).filter(name => name.startsWith('codex-cdx-xyz-') && name.endsWith('.jsonl')).length, 1);
});
