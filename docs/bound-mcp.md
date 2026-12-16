# One Orbit session over stdio MCP

A trusted host first creates an authorized native session using the normal handoff flow. Launch a separate adapter for that session and conversation. Use the same actual host thread ID as at handoff. Do not save live session IDs in shared configuration.

```sh
ORBIT_SESSION_ID="$session_uuid" ORBIT_CONVERSATION_ID="$thread_id" sbar-orbit mcp --bound
```

Use `mcp` and `--bound` as separate arguments. Pass the broker socket in `ORBIT_SOCKET` when not using the default. The host can use any model that supports the required tool calls and observation format. No model credentials are needed by Orbit. The host decides where screenshots and text go; a remote model is not local processing.

Expect only `orbit_observe`, `orbit_act`, `orbit_journal`, `orbit_narrow`, `orbit_pause`, `orbit_resume` and `orbit_stop`. Check the inventory before exposing it to a model, especially with older launchers that ignore flags. Do not also provide global MCP or shell access if relying on this restricted tool list. A fixed session is not read-only: actions can change or close the authorized application. Binding is routing, not broker authorization, an OS sandbox or continuous window isolation. Conversation off still applies.

An authenticated owner pause takes priority over adapter requests, including when the adapter already paused. It cancels queued agent input before broker dispatch, not input already sent to the application. A pending action or advisor may delay acknowledgement. Wait for the person to resume; do not retry cancelled actions automatically. An adapter can still resume its own ordinary pause when there is no owner hold. Keep the broker owner credential out of the model environment.

The launcher requires a fixed host conversation at startup, not an ID supplied by the model. If `ORBIT_CONVERSATION_ID` is absent, it checks `T3CODE_THREAD_ID`, `CODEX_THREAD_ID`, then `HERMES_SESSION_ID`. Conflicting tool arguments are rejected. These values are host assertions, not secret credentials: do not let the model configure the adapter environment.

Missing or malformed bindings, unknown arguments, and a session variable without the flag fail at startup. For the full adapter use `sbar-orbit mcp` with `ORBIT_SESSION_ID` unset. Never retry a failed bound startup in global mode.
