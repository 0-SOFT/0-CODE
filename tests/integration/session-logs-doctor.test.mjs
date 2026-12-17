// doctor must confirm the session-log save path is wired for every enabled engine (v2.1.2). The
// Codex check reads the installation receipt, whose paths carry the `.0-code/` prefix; a check that
// compared the unprefixed path reported the owned hook as "not owned" on every real install. This
// guards that regression and the OpenCode plugin wiring alongside it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installProject } from '../../core/project-installation.mjs';
import { doctorProject } from '../../core/project-doctor.mjs';
import { PROJECT_MODULES } from '../../core/project-modules.mjs';
import { cleanupTempDir } from '../helpers/index.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const scratch = join(dirname(repo.replace(/[\\/]$/, '')), 'scratch', 'tmp');
const modules = Object.fromEntries(Object.keys(PROJECT_MODULES).map(id => [id, false]));

test('doctor reports the session-log save path wired for Codex and OpenCode', t => {
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, 'session-logs-doctor-'));
  t.after(() => cleanupTempDir(root));
  installProject(root, { config: { engines: ['claude', 'codex', 'opencode'], language: 'ru',
    guard: { mode: 'allow-all' }, modules: { ...modules, session_logs: true } } });
  const checks = doctorProject(root).checks;
  const codex = checks.find(entry => entry.id === 'session-logs-codex');
  const opencode = checks.find(entry => entry.id === 'session-logs-opencode');
  assert.ok(codex, 'session-logs-codex check must run for an enabled Codex engine');
  assert.equal(codex.ok, true, codex.reason);
  assert.ok(opencode, 'session-logs-opencode check must run for an enabled OpenCode engine');
  assert.equal(opencode.ok, true, opencode.reason);
});

test('doctor omits the session-log checks when the module is disabled', t => {
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, 'session-logs-doctor-off-'));
  t.after(() => cleanupTempDir(root));
  installProject(root, { config: { engines: ['claude', 'codex', 'opencode'], language: 'ru',
    guard: { mode: 'allow-all' }, modules: { ...modules, session_logs: false } } });
  const ids = doctorProject(root).checks.map(entry => entry.id);
  assert.equal(ids.includes('session-logs-codex'), false);
  assert.equal(ids.includes('session-logs-opencode'), false);
});
