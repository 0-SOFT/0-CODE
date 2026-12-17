// Save actual transcripts using the document role; token accounting remains an optional module.
// One shared writer stores the transcript, the marked summary, optional usage and rotation for
// every engine; thin per-engine readers (here for Claude, elsewhere for Codex and OpenCode) only
// translate a native transcript into the common records the writer renders.
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findProjectRoot, loadProjectConfig, projectRelativePath } from './project-config.mjs';
const MARKER = '<!-- 0-CODE session log -->';
const DAY = 86400000;
function content(record) {
  return Array.isArray(record.message?.content) ? record.message.content
    : Array.isArray(record.message) ? record.message : Array.isArray(record.content) ? record.content : [];
}
// The Claude reader: turn native Claude transcript records into the common entry shape. Other
// engines have their own readers in core/session-readers.mjs; all feed the same writer.
export function claudeEntries(records) {
  const entries = [];
  for (const record of records) {
    if (record.type === 'user' || record.type === 'assistant') {
      const blocks = content(record);
      entries.push({ role: record.type,
        text: blocks.filter(block => block.type === 'text').map(block => block.text).join('\n'),
        tools: blocks.filter(block => block.type === 'tool_use').map(block => ({ name: block.name, input: block.input })) });
    } else if (record.type === 'tool_result') {
      entries.push({ toolResult: typeof record.content === 'string' ? record.content : JSON.stringify(record.content || '') });
    }
  }
  return entries;
}
function roleLabel(role, ru) {
  if (role === 'user') return ru ? '\u041f\u043e\u043b\u044c\u0437\u043e\u0432\u0430\u0442\u0435\u043b\u044c' : 'User';
  if (role === 'assistant') return ru ? '\u0410\u0433\u0435\u043d\u0442' : 'Assistant';
  return role.charAt(0).toUpperCase() + role.slice(1);
}
// Render the human-readable summary from common entries. The Claude engine keeps its exact former
// output (no engine line); other engines add an engine line so the transcript's origin is explicit.
export function renderSummary(entries, meta, project, now) {
  const ru = project.config.language.startsWith('ru');
  const text = [MARKER, `# ${ru ? '\u0416\u0443\u0440\u043d\u0430\u043b \u0441\u0435\u0441\u0441\u0438\u0438' : 'Session Log'}: ${meta.sessionId}`, '',
    `- ${now.toISOString()}`, `- ${meta.event}`, `- ${meta.projectDir}`,
    ...(meta.engineLabel ? [`- ${ru ? '\u0414\u0432\u0438\u0436\u043e\u043a' : 'Engine'}: ${meta.engineLabel}`] : []), ''];
  for (const entry of entries) {
    if ('toolResult' in entry) {
      const value = entry.toolResult;
      text.push(`<details><summary>${ru ? '\u0420\u0435\u0437\u0443\u043b\u044c\u0442\u0430\u0442' : 'Result'} (${value.length})</summary>`, '', '```', value.slice(0, 500), '```', '</details>', '');
      continue;
    }
    if (entry.text) text.push(`## ${roleLabel(entry.role, ru)}`, '', entry.text, '');
    for (const tool of entry.tools || []) {
      text.push(`### ${ru ? '\u0418\u043d\u0441\u0442\u0440\u0443\u043c\u0435\u043d\u0442' : 'Tool'}: ${tool.name}`, '', '```json', JSON.stringify(tool.input, null, 2), '```', '');
    }
  }
  return text.join('\n') + '\n';
}
// Only files paired with our marked summary are rotated. User logs and usage history stay intact.
function rotate(directory, now) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name), stat = lstatSync(file);
    if (stat.isSymbolicLink()) continue;
    if (entry.isDirectory()) { rotate(file, now); continue; }
    if (!entry.name.endsWith('.summary.md') || stat.nlink !== 1 || now - stat.mtimeMs <= 30 * DAY) continue;
    if (!readFileSync(file, 'utf8').startsWith(MARKER + '\n')) continue;
    const transcript = file.slice(0, -'.summary.md'.length) + '.jsonl';
    if (existsSync(transcript)) {
      const paired = lstatSync(transcript);
      if (paired.isSymbolicLink() || !paired.isFile() || paired.nlink !== 1) continue;
      unlinkSync(transcript);
    }
    unlinkSync(file);
  }
}
function assertOrdinary(file) {
  if (existsSync(file) && (lstatSync(file).isSymbolicLink() || !lstatSync(file).isFile() || lstatSync(file).nlink !== 1)) {
    throw new Error('Session log target is not an ordinary file');
  }
}
// The shared writer. Engines supply the native transcript bytes to store, the common entries for
// the summary, and — only where the engine reports it — an already-rendered usage object/section.
// Place, ownership marker, link and foreign-file protection, and 30-day rotation live here once.
export function writeSessionLog({ project, engine, sessionId, nameId, transcriptBytes, entries,
  event, now = new Date(), usage = null, usageSection = '' }) {
  if (project.installed && !project.config.modules.session_logs) return null;
  const id = String(nameId ?? sessionId);
  if (projectRelativePath(id).includes('/')) throw new Error('Session identifier cannot contain a directory');
  const date = now.toISOString().slice(0, 10);
  const logs = project.documentPath('logs');
  let destination = project.documentPath('logs', { date, id, name: 'session', version: 'session' });
  if (!project.installed) {
    const directory = join(logs, date), short = id.slice(0, 8);
    const previous = existsSync(directory) && readdirSync(directory).find(name => name.endsWith(`_${short}.jsonl`));
    destination = join(directory, previous || `${now.toISOString().slice(11, 19).replaceAll(':', '-')}_${short}.jsonl`);
  }
  mkdirSync(dirname(destination), { recursive: true });
  const base = destination.replace(/\.jsonl$/, '');
  for (const file of [destination, base + '.summary.md']) assertOrdinary(file);
  if (project.installed && existsSync(destination)
    && (!existsSync(base + '.summary.md') || !readFileSync(base + '.summary.md', 'utf8').startsWith(MARKER + '\n'))) {
    throw new Error('Existing project log has no session ownership marker');
  }
  writeFileSync(destination, transcriptBytes);
  let rendered = renderSummary(entries, { sessionId, event,
    projectDir: project.projectDir, engineLabel: engine === 'claude' ? undefined : engine }, project, now);
  if (usage) {
    const file = base + '.usage.json';
    assertOrdinary(file);
    writeFileSync(file, JSON.stringify(usage, null, 2) + '\n');
    rendered += usageSection;
  }
  writeFileSync(base + '.summary.md', rendered);
  rotate(logs, now.getTime());
  return { transcript: destination, summary: base + '.summary.md', id: basename(base) };
}
export async function saveSessionLog(payload, { env = process.env, now = new Date() } = {}) {
  if (!payload?.transcript_path || !payload.session_id || !existsSync(payload.transcript_path)) return null;
  if (!String(payload.transcript_path).endsWith('.jsonl')) throw new Error('Transcript must be a JSONL file');
  const root = env.CLAUDE_PROJECT_DIR || findProjectRoot(payload.cwd || process.cwd());
  const project = loadProjectConfig({ projectDir: root, env });
  if (project.installed && !project.config.modules.session_logs) return null;
  const id = String(payload.session_id);
  if (projectRelativePath(id).includes('/')) throw new Error('Session identifier cannot contain a directory');
  const bytes = readFileSync(payload.transcript_path), records = bytes.toString('utf8').split(/\r?\n/).filter(Boolean).flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
  let usage = null, usageSection = '';
  const reporter = join(project.frameworkDir, 'lib', 'token-report.mjs');
  if ((!project.installed || project.config.modules.token_usage) && existsSync(reporter)) {
    const { readSessionUsage, sessionSection } = await import(pathToFileURL(reporter).href);
    usage = { ...readSessionUsage(payload.transcript_path), transcript: payload.transcript_path, generated_at: now.toISOString() };
    usageSection = sessionSection(usage);
  }
  return writeSessionLog({ project, engine: 'claude', sessionId: id, nameId: id, transcriptBytes: bytes,
    entries: claudeEntries(records), event: payload.hook_event_name || 'Stop', now, usage, usageSection });
}
