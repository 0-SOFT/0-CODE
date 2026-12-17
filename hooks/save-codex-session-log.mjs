#!/usr/bin/env node
// Codex SessionEnd hook. Codex emits empty stdout for a routine hook; parsing and paths are in the
// shared core. A failure is reported on stderr and never aborts Codex.
import { readFileSync } from 'node:fs';
import { saveCodexSessionLog } from '../core/engine-session-log.mjs';
try { saveCodexSessionLog(JSON.parse(readFileSync(0, 'utf8') || '{}')); }
catch (error) { process.stderr.write(`save-codex-session-log: ${error.message}\n`); }
