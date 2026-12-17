// The supervisor path for engine session logs (v2.1.2). Under the supervisor the native
// end-of-session events never fire — Codex `exec` sends no SessionEnd, OpenCode `run` exposes no
// session.idle — so each backend fills the SAME shared writer after a successful turn: OpenCode
// from the parsed event stream it already returned, Codex from the rollout in its managed home.
// These tests drive the real supervisor loop with the real backends (only the CLI launch and the
// pre-turn scaffolding are stubbed) and prove the files land in the logs role with the ownership
// marker and the engine line — and that a log failure never breaks a turn.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { runLoop } from '../../core/supervisor.mjs';
import { OpenCodeBackend } from '../../core/backends/opencode.mjs';
import { CodexBackend } from '../../core/backends/codex.mjs';
import { mkTempProject, cleanupTempDirSync } from '../helpers/index.mjs';

function install(root) {
  mkdirSync(join(root, '.0-code/run'), { recursive: true });
  writeFileSync(join(root, '.0-code/config.json'), JSON.stringify({
    engines: ['claude', 'codex', 'opencode'], language: 'ru',
    modules: { session_logs: true, telegram: false },
    documents: { logs: { path: 'logs/sessions', name: '<id>-<date>.jsonl' } } }));
}

const LOGS = root => join(root, 'logs', 'sessions');
const found = (root, prefix) => readdirSync(LOGS(root))
  .filter(name => name.startsWith(prefix) && name.endsWith('.jsonl'));

test('supervisor saves the OpenCode transcript reconstructed from the event stream', async () => {
  const p = mkTempProject({ current_version: '1', next_step_prompt: 'go' });
  const root = dirname(dirname(p.stateFile));
  try {
    install(root);
    const backend = new OpenCodeBackend({ env: { ...process.env } });
    backend.ensureReady = async () => ({ restored: [] });
    backend.runTurn = async () => ({ ok: true, output: '\u043e\u0442\u0432\u0435\u0442', sessionId: 'oc-sup',
      raw: [{ type: 'text', part: { text: '\u043e\u0442\u0432\u0435\u0442' } },
        { type: 'tool', part: { tool: 'bash', state: { input: { command: 'ls' }, output: 'ok' } } }] });
    const result = await runLoop({ projectDir: root, stateFile: p.stateFile, backend,
      useLock: false, usePreflight: false, maxLoops: 1 });
    assert.equal(result.loops, 1);
    const jsonl = found(root, 'opencode-oc-sup-');
    assert.equal(jsonl.length, 1);
    const summary = readFileSync(join(LOGS(root), jsonl[0].replace(/\.jsonl$/, '') + '.summary.md'), 'utf8');
    assert.match(summary, /<!-- 0-CODE session log -->/);
    assert.match(summary, /\u0414\u0432\u0438\u0436\u043e\u043a: opencode/);
    assert.match(summary, /\u043e\u0442\u0432\u0435\u0442/);
    assert.match(summary, /bash/);
  } finally { p.cleanup(); }
});

const rollout = [
  { type: 'session_meta', payload: { creator_user_id: 'u', creator_account_id: 'a', session_id: 'cdx-sup', cwd: '/p', cli_version: '0.162.1' } },
  { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '\u0441\u0434\u0435\u043b\u0430\u0439' }] } },
  { type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{"cmd":"ls"}', call_id: 'c1' } },
  { type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'file.txt' } },
  { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '\u0433\u043e\u0442\u043e\u0432\u043e' }] } },
].map(line => JSON.stringify(line)).join('\n') + '\n';

test('supervisor saves the Codex rollout from the managed CODEX_HOME', async () => {
  const p = mkTempProject({ current_version: '1', next_step_prompt: 'go' });
  const root = dirname(dirname(p.stateFile));
  const home = mkdtempSync(join(tmpdir(), 'codex-sup-home-'));
  try {
    install(root);
    const backend = new CodexBackend({ env: { ...process.env }, homeDir: home, homeMode: 'managed' });
    // The managed home the turn would run with — exactly what saveSessionLog recomputes for this cwd.
    const executionHome = backend.home.plan({ cwd: root }).executionHome;
    const dir = join(executionHome, 'sessions', '2026', '12', '12');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'rollout-2026-12-12T00-00-00-cdx-sup.jsonl'), rollout);
    backend.ensureReady = async () => ({ restored: [] });
    backend.runTurn = async () => ({ ok: true, output: '\u0433\u043e\u0442\u043e\u0432\u043e', sessionId: 'cdx-sup' });
    const result = await runLoop({ projectDir: root, stateFile: p.stateFile, backend,
      useLock: false, usePreflight: false, maxLoops: 1 });
    assert.equal(result.loops, 1);
    const jsonl = found(root, 'codex-cdx-sup-');
    assert.equal(jsonl.length, 1);
    const stored = readFileSync(join(LOGS(root), jsonl[0]), 'utf8');
    assert.equal(stored.includes('creator_user_id'), false);
    const summary = readFileSync(join(LOGS(root), jsonl[0].replace(/\.jsonl$/, '') + '.summary.md'), 'utf8');
    assert.match(summary, /<!-- 0-CODE session log -->/);
    assert.match(summary, /\u0414\u0432\u0438\u0436\u043e\u043a: codex/);
    assert.match(summary, /\u0433\u043e\u0442\u043e\u0432\u043e/);
    assert.match(summary, /shell/);
  } finally { p.cleanup(); cleanupTempDirSync(home); }
});

test('a session-log failure is contained and never breaks the turn', async () => {
  const p = mkTempProject({ current_version: '1', next_step_prompt: 'go' });
  const root = dirname(dirname(p.stateFile));
  try {
    install(root);
    let called = 0;
    const backend = { id: 'opencode',
      async runTurn() { return { ok: true, output: 'OK', sessionId: 'oc-boom', raw: [] }; },
      async saveSessionLog() { called++; throw new Error('disk on fire'); } };
    const result = await runLoop({ projectDir: root, stateFile: p.stateFile, backend,
      useLock: false, usePreflight: false, maxLoops: 1 });
    assert.equal(result.loops, 1);
    assert.equal(called, 1);
  } finally { p.cleanup(); }
});
