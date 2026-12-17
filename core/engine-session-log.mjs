// Bind the per-engine readers to disk and the shared writer. The pure translation lives in
// core/session-readers.mjs; here we locate the native transcript (Codex) or accept the already
// fetched messages (OpenCode) and hand common entries to core/session-log.mjs.
import { existsSync, readFileSync, readdirSync, statSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { findProjectRoot, loadProjectConfig } from './project-config.mjs';
import { writeSessionLog } from './session-log.mjs';
import { readCodexRollout, opencodeEntries, opencodeTranscript, opencodeEntriesFromEvents } from './session-readers.mjs';

// Codex names each rollout rollout-<ISO>-<uuid>.jsonl, and the uuid is the session id. Prefer an
// explicit transcript path; otherwise find the newest rollout under this home whose name carries
// the session id. Both homes are covered because the SessionEnd hook runs with the CODEX_HOME the
// session used (managed under the supervisor, personal in a manual run).
function findRolloutIn(root, sessionId) {
  const sessions = join(root, 'sessions');
  if (!existsSync(sessions)) return null;
  let best = null;
  const walk = dir => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      try { if (lstatSync(path).isSymbolicLink()) continue; } catch { continue; }
      if (entry.isDirectory()) { walk(path); continue; }
      if (!entry.name.startsWith('rollout-') || !entry.name.endsWith('.jsonl')) continue;
      if (sessionId && !entry.name.includes(sessionId)) continue;
      const mtime = statSync(path).mtimeMs;
      if (!best || mtime > best.mtime) best = { path, mtime };
    }
  };
  walk(sessions);
  return best?.path || null;
}

export function locateCodexRollout({ sessionId, transcriptPath, env = process.env, userHome = homedir() } = {}) {
  if (transcriptPath && String(transcriptPath).endsWith('.jsonl') && existsSync(transcriptPath)) return transcriptPath;
  const homes = [...new Set([env.CODEX_HOME, join(userHome, '.codex')].filter(Boolean))];
  for (const home of homes) { const found = findRolloutIn(home, sessionId); if (found) return found; }
  return null;
}

// Codex SessionEnd hook. transcript_path may be null and the event may lag, so the rollout is
// found by id when needed. A missing rollout writes nothing rather than an empty log.
export function saveCodexSessionLog(payload, { env = process.env, now = new Date() } = {}) {
  if (!payload || !payload.session_id) return null;
  const rollout = locateCodexRollout({ sessionId: String(payload.session_id), transcriptPath: payload.transcript_path, env });
  if (!rollout) return null;
  const parsed = readCodexRollout(readFileSync(rollout, 'utf8'), { fallbackSessionId: String(payload.session_id) });
  const root = env.CLAUDE_PROJECT_DIR || findProjectRoot(payload.cwd || parsed.cwd || process.cwd());
  const project = loadProjectConfig({ projectDir: root, env });
  if (!project.installed || !project.config.engines.includes('codex')) return null;
  const sessionId = parsed.sessionId || String(payload.session_id);
  return writeSessionLog({ project, engine: 'codex', sessionId, nameId: `codex-${sessionId}`,
    transcriptBytes: parsed.bytes, entries: parsed.entries, event: payload.hook_event_name || 'SessionEnd', now });
}

// OpenCode: the plugin fetches the session messages through the server API and passes them here.
export function saveOpenCodeSessionLog({ sessionID, messages, cwd, env = process.env, now = new Date() } = {}) {
  if (!sessionID) return null;
  const root = env.CLAUDE_PROJECT_DIR || findProjectRoot(cwd || process.cwd());
  const project = loadProjectConfig({ projectDir: root, env });
  if (!project.installed || !project.config.engines.includes('opencode')) return null;
  return writeSessionLog({ project, engine: 'opencode', sessionId: String(sessionID), nameId: `opencode-${sessionID}`,
    transcriptBytes: opencodeTranscript(messages), entries: opencodeEntries(messages), event: 'session.idle', now });
}

// Supervisor fallback for OpenCode: no server to query, so reconstruct from the parsed events the
// backend already returned. Codex under the supervisor uses the rollout locator above instead.
export function saveOpenCodeTurnLog({ project, sessionID, raw, now = new Date() } = {}) {
  if (!sessionID || !project?.installed || !project.config.engines.includes('opencode')) return null;
  const list = Array.isArray(raw) ? raw : [];
  return writeSessionLog({ project, engine: 'opencode', sessionId: String(sessionID), nameId: `opencode-${sessionID}`,
    transcriptBytes: Buffer.from(list.map(event => JSON.stringify(event)).join('\n') + (list.length ? '\n' : '')),
    entries: opencodeEntriesFromEvents(raw), event: 'session.idle', now });
}
