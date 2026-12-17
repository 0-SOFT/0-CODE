// Thin per-engine readers: translate a native Codex or OpenCode transcript into the common entry
// shape that core/session-log.mjs renders. No disk, no engine SDK — just format translation, so
// unknown record kinds are skipped rather than fatal and the shared writer owns everything else.

// --- Codex (rollout JSONL) ---
//
// Each rollout line is an envelope {timestamp, ordinal, type, payload}. The first line is
// session_meta; its payload carries session_id, cwd and git but also the personal creator_user_id
// and creator_account_id — those two never leave the machine, so the stored transcript drops them.
const CODEX_PERSONAL_META = ['creator_user_id', 'creator_account_id'];

function parseJsonMaybe(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
}

// Translate rollout records into common entries. Known conversational kinds become messages, tool
// calls and their outputs; reasoning (encrypted) and bookkeeping records are skipped.
export function codexEntries(records) {
  const entries = [];
  for (const record of records) {
    if (!record || record.type !== 'response_item' || !record.payload) continue;
    const payload = record.payload;
    if (payload.type === 'message' || payload.type === 'agent_message') {
      const role = payload.role === 'user' || payload.role === 'assistant' ? payload.role
        : payload.type === 'agent_message' ? 'assistant' : (payload.role || 'user');
      const text = (Array.isArray(payload.content) ? payload.content : [])
        .filter(item => item && (item.type === 'input_text' || item.type === 'output_text') && typeof item.text === 'string')
        .map(item => item.text).join('\n');
      if (text) entries.push({ role, text, tools: [] });
    } else if (payload.type === 'function_call' || payload.type === 'custom_tool_call') {
      const name = payload.name || 'tool';
      entries.push({ role: 'assistant', text: '', tools: [{ name, input: parseJsonMaybe(payload.arguments ?? payload.input) }] });
    } else if (payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output') {
      const output = payload.output;
      entries.push({ toolResult: typeof output === 'string' ? output : JSON.stringify(output ?? '') });
    }
  }
  return entries;
}

// Read the native rollout and produce the sanitized bytes to store plus the common entries. Lines
// other than session_meta are preserved verbatim; only the meta line is re-serialized without the
// two personal identifiers. A missing session_meta is tolerated — the id falls back to the caller's.
export function readCodexRollout(text, { fallbackSessionId } = {}) {
  const lines = String(text || '').split(/\r?\n/);
  const records = [], out = [];
  let sessionId, cwd;
  for (const line of lines) {
    if (!line.trim()) continue;
    let record;
    try { record = JSON.parse(line); } catch { out.push(line); continue; }
    records.push(record);
    if (record.type === 'session_meta' && record.payload) {
      sessionId = sessionId || record.payload.session_id || record.payload.id;
      cwd = cwd || record.payload.cwd;
      const payload = { ...record.payload };
      for (const key of CODEX_PERSONAL_META) delete payload[key];
      out.push(JSON.stringify({ ...record, payload }));
    } else out.push(line);
  }
  return { sessionId: sessionId || fallbackSessionId, cwd, entries: codexEntries(records),
    bytes: Buffer.from(out.join('\n') + (out.length ? '\n' : '')) };
}

// --- OpenCode (session messages via the server API) ---
//
// The server returns an array of { info: Message, parts: Part[] }. Text parts hold the prose; tool
// parts carry the call input and, once completed, the output. Reasoning and step markers are
// skipped. There is no native single file, so the stored transcript is the message array as JSONL.
export function opencodeEntries(messages) {
  const entries = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    const role = message?.info?.role === 'assistant' ? 'assistant' : 'user';
    const parts = Array.isArray(message?.parts) ? message.parts : [];
    const text = parts.filter(part => part?.type === 'text' && !part.synthetic && typeof part.text === 'string')
      .map(part => part.text).join('\n');
    const toolParts = parts.filter(part => part?.type === 'tool');
    const tools = toolParts.map(part => ({ name: part.tool || 'tool', input: part.state?.input ?? {} }));
    if (text || tools.length) entries.push({ role, text, tools });
    for (const part of toolParts) {
      if (part.state?.status === 'completed' && typeof part.state.output === 'string') {
        entries.push({ toolResult: part.state.output });
      } else if (part.state?.status === 'error' && typeof part.state.error === 'string') {
        entries.push({ toolResult: part.state.error });
      }
    }
  }
  return entries;
}

export function opencodeTranscript(messages) {
  const list = Array.isArray(messages) ? messages : [];
  return Buffer.from(list.map(message => JSON.stringify(message)).join('\n') + (list.length ? '\n' : ''));
}

// The supervisor has no server to query, only the parsed event stream. Reconstruct comparable
// entries from the raw OpenCode events (text, tool_use, tool, error) so the fallback path still
// yields a readable summary and a stored transcript.
export function opencodeEntriesFromEvents(raw) {
  const entries = [];
  let text = '';
  const flush = () => { if (text) { entries.push({ role: 'assistant', text, tools: [] }); text = ''; } };
  for (const event of Array.isArray(raw) ? raw : []) {
    const part = event?.part || {};
    if (event?.type === 'text' && typeof part.text === 'string') text += part.text;
    else if (event?.type === 'tool_use' || event?.type === 'tool') {
      flush();
      entries.push({ role: 'assistant', text: '', tools: [{ name: part.tool || event.tool || 'tool', input: part.state?.input ?? part.input ?? {} }] });
      if (typeof part.state?.output === 'string') entries.push({ toolResult: part.state.output });
    } else if (event?.type === 'error') {
      flush();
      const message = event.error?.data?.message || event.error?.message || event.error?.name || 'error';
      entries.push({ toolResult: String(message) });
    }
  }
  flush();
  return entries;
}
