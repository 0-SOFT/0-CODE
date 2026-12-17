# Engine operation

The single project setting table is [PROJECT_SETTINGS](PROJECT_SETTINGS.md). Resolution is **explicit flags > environment > project configuration > engine preferences**, with operational defaults only where the driver needs them. Unspecified model and effort are omitted from engine arguments; native login, MCP and user preferences remain available. Engines receive only compatible tool formats; the catalog and receipt name adaptations and unsupported fields.

Claude uses `CLAUDE_MODEL`, `CLAUDE_EFFORT`, `CLAUDE_HEADLESS_PERMISSION_MODE` and `CLAUDE_STRICT_MCP`. Headless permission mode defaults to `bypassPermissions`; strict MCP defaults off. Existing native hooks are preserved when compatible; a foreign Stop or PreToolUse driver is a collision. [Claude setup](../CLAUDE_CODE_SETUP.md) explains the driver.

Codex uses `CODEX_MODEL`, `CODEX_REASONING_EFFORT`, `CODEX_SANDBOX`, `CODEX_HOME_MODE`, `FRAMEWORK_CODEX_HOME`, `CODEX_INSTRUCTIONS_MAX_BYTES` and `CODEX_STRICT_VERSION`. Personal home and `danger-full-access` are defaults. Managed execution home and sandboxing are explicit choices. Authentication is never copied. To log into a managed home, scope `CODEX_HOME` to login only, restore its previous value, then select that home with `FRAMEWORK_CODEX_HOME`. A positive explicit instruction limit is honored; otherwise the engine decides. Formats were checked with Codex 0.162; strict version checking is opt-in. Unrecognized versions are reported rather than silently claimed compatible.

OpenCode uses `OPENCODE_MODEL` and `OPENCODE_VARIANT`. Its project guard lives in `.opencode/plugins/0-code-safety-guard.js`, calling the shared installed detector. Native personal MCP and account connectors are not transferred into another engine merely because their names match. A connector unavailable in an engine is reported.

Shared driver variables are `AGENT_IDLE_TIMEOUT_MS`, `AGENT_TURN_TIMEOUT_MS`, `AGENT_NETWORK_RETRIES`. Defaults are 99 minutes idle, 9999 hours per turn and retries without a framework cap. Zero disables a timeout. These are operational timeouts, separate from iteration or budget limits in state.

`SAFETY_GUARD_MODE` overrides project guard mode. `arbiter` permits safe tools and denies dangerous ones; `guard-only` denies dangerous tools and otherwise leaves native decisions alone; `confirm` requires an explicit substantive reason for a contextual exception; `allow-all` disables denials. Force push requires a reason in every enabled mode. Root/home destruction, formatting and mass process termination cannot be confirmed. Invalid mode names retain the safe default and report the error. Native `ask` rules can still prompt regardless of the hook; inspect their origin before changing them.

Doctor checks the local CLI with `--version`, owned files, state, local MCP prerequisites and installed guard denial/allow controls. It invokes no model. Successful registration is distinct from a live MCP connection or external authorization. The public catalog contains context7, playwright, chrome-devtools, sequential-thinking and memory; private tool bodies are excluded. npm versions in the manifest are tested SemVer minima, and valid newer packages are preserved after separate name/entry checks. Package requirements and native user-directory overrides are listed in the settings guide.

## Session logs

With `modules.session_logs` enabled, open `*.summary.md` in [the configured logs directory](PROJECT_SETTINGS.md#session-logs), then the corresponding `*.jsonl` for the underlying records. Capture depends on how the engine runs:

| Engine | Manual session | External supervisor |
| --- | --- | --- |
| Claude Code | `Stop` and `SessionEnd` hooks copy the native transcript. For isolated sessions, launch with the configured settings overlay. | Uses the same hooks. |
| Codex | Register `node "<project>/.0-code/hooks/save-codex-session-log.mjs"` as a `SessionEnd` command in the approved Codex configuration. Replace `<project>` with the absolute project path. The hook reads the rollout from the active Codex home. | `--backend codex` looks up the session ID under the execution home's `sessions/` after a successful turn, even when `exec` skips `SessionEnd`. A missing rollout produces no transcript. |
| OpenCode | On `session.idle`, the project plugin retrieves messages and their parts through the session API. | `--backend opencode` saves the turn's JSON events. This captures what the CLI emitted, not a database export or the history of earlier turns. |

Run `node .0-code/tools/0code.mjs doctor --json` from the project root. For enabled engines, `session-logs-codex` checks installation and ownership of the hook, not its registration in personal settings. `session-logs-opencode` checks the plugin's idle handler. To verify actual capture, finish a short manual session and check for the new file pair. Repeat with the supervisor if you use it.

The supervisor also records each attempt, including probes, failures and retries, with a `supervisor-<uuid>` identifier in the same directory. These diagnostic journals redact known secrets and do not count tokens a second time. Transcripts, summaries and journals can contain private text. Keep them out of version control.

In an installed project's personal Codex mode, captured guard snapshots stay in ignored .0-code/run/codex-guard; CODEX_HOME still points to the personal login. The host restores its captured bytes before turns. Explicit managed authentication homes remain separate and cannot overlap personal homes or writable roots. CLI MCP overrides use literal dotted keys; TOML table quoting is a different syntax.
