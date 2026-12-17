// Portable project entrypoint; the external supervisor retains its independent host snapshot.
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { loadProjectConfig } from '../project-config.mjs';
import { decidePermission, guardAuditRecord, resolveMode } from '../permission-decision.mjs';
export const PROJECT_PLUGIN_PATH='.opencode/plugins/0-code-safety-guard.js';
export const PROJECT_PLUGIN_ENTRY='export { SafetyGuard } from "../../.0-code/core/backends/project-opencode-plugin.mjs";\n';

export const SafetyGuard=async ({directory,worktree,client}={})=>{
  const cwd=directory||worktree||process.cwd();
  const project=loadProjectConfig({projectDir:cwd});
  return {
    'tool.execute.before':async (input,output)=>{
      const command=output?.args?.command||output?.args?.cmd;if(!command) return;
      const report=resolveMode(project.guardEnvironment);
      if(!report.recognised) console.error(`safety-guard: unknown mode; using ${report.mode}`);
      const event={tool_name:input?.tool||'Bash',tool_input:{command:String(command)}};
      const result=decidePermission(event,report),verdict=result?.hookSpecificOutput;
      try {
        const entry=guardAuditRecord(event,result,report);
        if(entry) {const file=project.runtimePath('guard.log');mkdirSync(dirname(file),{recursive:true});appendFileSync(file,JSON.stringify(entry)+'\n');}
      } catch { /* an unavailable audit log cannot change enforcement */ }
      if(verdict?.permissionDecision==='deny') throw new Error(verdict.permissionDecisionReason);
    },
    // End of a turn: read the full session transcript through the server API and store it beside
    // Claude's. Logging must never disturb the session, so every failure is swallowed.
    event:async ({event}={})=>{
      if(event?.type!=='session.idle'||!project.config.modules.session_logs||!project.config.engines.includes('opencode')) return;
      const sessionID=event.properties?.sessionID;if(!sessionID||!client?.session?.messages) return;
      try {
        const response=await client.session.messages({path:{id:sessionID},query:{directory:cwd}});
        const messages=response?.data??response;
        // session-log.mjs ships only with the module; import lazily so the guard never depends on it.
        const {saveOpenCodeSessionLog}=await import('../engine-session-log.mjs');
        saveOpenCodeSessionLog({sessionID,messages,cwd});
      } catch { /* a failed read leaves the previous log untouched */ }
    },
  };
};
