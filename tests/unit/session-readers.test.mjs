import test from 'node:test';
import assert from 'node:assert/strict';
import { codexEntries, readCodexRollout, opencodeEntries, opencodeTranscript, opencodeEntriesFromEvents } from '../../core/session-readers.mjs';

// A minimal rollout built from the real 0.162 envelope shape, with synthetic content only.
const rolloutLines = [
  { timestamp: '2026-12-12T00:00:00Z', ordinal: 0, type: 'session_meta', payload: {
    creator_user_id: 'personal-user', creator_account_id: 'personal-account',
    session_id: 'cdx-123', cwd: '/project', cli_version: '0.162.1' } },
  { type: 'turn_context', payload: { cwd: '/project' } },
  { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '\u043f\u0440\u0438\u0432\u0435\u0442' }] } },
  { type: 'response_item', payload: { type: 'reasoning', encrypted_content: 'opaque', summary: [] } },
  { type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{"cmd":"ls"}', call_id: 'c1' } },
  { type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'file.txt' } },
  { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '\u0433\u043e\u0442\u043e\u0432\u043e' }] } },
  { type: 'token_usage_record', payload: { usage: { input_tokens: 5, output_tokens: 2 } } },
];
const rolloutText = rolloutLines.map(line => JSON.stringify(line)).join('\n') + '\n';

test('readCodexRollout drops personal identifiers and keeps every other line intact', () => {
  const { sessionId, bytes } = readCodexRollout(rolloutText);
  assert.equal(sessionId, 'cdx-123');
  const stored = bytes.toString('utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
  assert.equal(stored[0].payload.session_id, 'cdx-123');
  assert.equal('creator_user_id' in stored[0].payload, false);
  assert.equal('creator_account_id' in stored[0].payload, false);
  assert.equal(stored.length, rolloutLines.length); // nothing dropped, only sanitized
  assert.equal(stored[7].type, 'token_usage_record');
});

test('codexEntries translates messages, tool calls and outputs; skips reasoning and bookkeeping', () => {
  const entries = codexEntries(rolloutLines);
  assert.deepEqual(entries, [
    { role: 'user', text: '\u043f\u0440\u0438\u0432\u0435\u0442', tools: [] },
    { role: 'assistant', text: '', tools: [{ name: 'shell', input: { cmd: 'ls' } }] },
    { toolResult: 'file.txt' },
    { role: 'assistant', text: '\u0433\u043e\u0442\u043e\u0432\u043e', tools: [] },
  ]);
});

test('readCodexRollout tolerates a missing session_meta and uses the fallback id', () => {
  const text = JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] } }) + '\n';
  const { sessionId, entries } = readCodexRollout(text, { fallbackSessionId: 'fb' });
  assert.equal(sessionId, 'fb');
  assert.equal(entries.length, 1);
});

const messages = [
  { info: { role: 'user' }, parts: [{ type: 'text', text: 'build it' }] },
  { info: { role: 'assistant' }, parts: [
    { type: 'reasoning', text: 'thinking' },
    { type: 'text', text: 'running a command' },
    { type: 'tool', tool: 'bash', state: { status: 'completed', input: { command: 'ls' }, output: 'file.txt' } },
    { type: 'text', text: 'synthetic note', synthetic: true },
  ] },
];

test('opencodeEntries reads text and tool parts, keeps output, skips reasoning and synthetic text', () => {
  const entries = opencodeEntries(messages);
  assert.deepEqual(entries, [
    { role: 'user', text: 'build it', tools: [] },
    { role: 'assistant', text: 'running a command', tools: [{ name: 'bash', input: { command: 'ls' } }] },
    { toolResult: 'file.txt' },
  ]);
});

test('opencodeTranscript serialises the message array as JSONL', () => {
  const bytes = opencodeTranscript(messages);
  const lines = bytes.toString('utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 2);
  assert.deepEqual(JSON.parse(lines[0]), messages[0]);
});

test('opencodeEntriesFromEvents reconstructs the supervisor fallback transcript', () => {
  const raw = [
    { type: 'text', part: { text: 'one ' } },
    { type: 'text', part: { text: 'two' } },
    { type: 'tool', part: { tool: 'bash', state: { input: { command: 'ls' }, output: 'ok' } } },
    { type: 'error', error: { name: 'Boom', data: { message: 'failed' } } },
  ];
  assert.deepEqual(opencodeEntriesFromEvents(raw), [
    { role: 'assistant', text: 'one two', tools: [] },
    { role: 'assistant', text: '', tools: [{ name: 'bash', input: { command: 'ls' } }] },
    { toolResult: 'ok' },
    { toolResult: 'failed' },
  ]);
});
