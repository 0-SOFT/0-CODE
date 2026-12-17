import test from 'node:test';
import assert from 'node:assert/strict';
import { claudeTurnResult } from '../../core/backends/claude.mjs';

const warning = 'SessionEnd hook ["${CLAUDE_PROJECT_DIR}/.0-code/hooks/run-hook.cmd" save-session-log] failed: Hook cancelled';
const raw = { type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: 'test', total_cost_usd: 1 };
const exit = { status: 1, stdout: JSON.stringify(raw), stderr: warning + '\r\n' };

test('Claude keeps the completed turn and reports the cancelled SessionEnd logger', () => {
  assert.deepEqual(claudeTurnResult(exit), {
    ok: true, output: 'done', sessionId: 'test', costUsd: 1, raw, warning,
  });
});

test('SessionEnd cancellation alone never proves success', () => {
  for (const stdout of ['', 'done', '{', '{}', ...[
    { is_error: true }, { subtype: 'error_max_turns' }, { result: undefined }, { type: 'assistant' },
    { errors: ['API failure'] }, { error: 'failure' },
  ].map(fields => JSON.stringify({ ...raw, ...fields }))]) {
    assert.equal(claudeTurnResult({ ...exit, stdout }).ok, false, stdout);
  }
});

test('Claude preserves process failures, unrelated hooks and additional diagnostics', () => {
  for (const fields of [
    { status: null }, { status: 2 }, { timedOut: true }, { aborted: true }, { truncated: true },
    { cleanupRefused: true }, { stderr: '' }, { stderr: warning + '\nAPI failure' },
    { stderr: warning.replace('SessionEnd', 'Stop') }, { stderr: warning.replace('save-session-log', 'other') },
    { stderr: warning.replace('Hook cancelled', 'write failed') },
  ]) assert.equal(claudeTurnResult({ ...exit, ...fields }).ok, false, JSON.stringify(fields));
});
