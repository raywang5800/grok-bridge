# Grok Bridge

[中文使用说明](README.zh-CN.md) · [MIT license](LICENSE) · v0.1.2

**Bring a Grok review from the terminal to your desktop, then let your coding assistant pick up where you left off.** On macOS, Codex, Claude Code or a script can use Grok Bridge to start a review or bring an existing local Grok CLI conversation into the matching repository in Grok Build Desktop. The conversation keeps its original ID and history.

> Use one writer at a time. The bridge syncs on demand without an Agent Worker. Model requests still go to Grok, so share only material you have permission to send.

## Why this exists

Suppose you add a crucial detail on the desktop and ask your terminal assistant to continue the review. Running `grok --resume` directly can miss that desktop exchange. A bridge send pulls in new desktop messages first, then syncs the result back to the desktop. If the histories have diverged, the bridge stops to avoid overwriting either side.

| When | How to use it |
| --- | --- |
| You want an independent opinion | Give Grok the change on its own. Ask for counterexamples before the coding assistant compares findings with another AI reviewer. |
| You want to take over a review | Use `import` to open an idle local CLI conversation from the same repository on the desktop with its history intact. |
| You have new evidence | Describe the failure on the desktop. Have the coding assistant use `send` to ask for a test in the same conversation. |

## Which test is missing from a retry fix?

```mermaid
sequenceDiagram
    participant C as Codex
    participant G as Grok
    actor U as Developer
    C->>G: Send retry logic via Bridge. Could this create a duplicate order?
    G-->>C: Yes, if each retry generates a fresh idempotency key
    U->>G: Add on desktop that existing tests only simulate connection failures
    G-->>U: Simulate a lost response after the order was created
    C->>G: Continue via Bridge. What should the test assert?
    G-->>C: Both requests use the same key and only one order exists
```

The coding assistant chooses which snippets to share and compares the answers. If Antigravity also reviews the change, each reviewer keeps its own session ID.

Independent community project with no affiliation with xAI. The plugin provides one skill and requires a separate companion CLI. There are no hooks, MCP servers or background sync jobs.

## What changed in 0.1.2 (FIX2)

If you cancel a review while Grok is summarizing a long conversation, the CLI may have one more turn than Desktop. **Check both histories before sending anything else.** When the original receipt and the native cancellation record agree, [recover with the original request key](#interpret-a-receipt-and-recover-safely) to bring that turn into Desktop without asking Grok again.

- FIX2 checks that cancellation follows the start of the same run. Any empty placeholder must fall within that time window. This also lets the next turn continue under the same session ID.
- The full summary must match the archive. For example, “keep 10” cannot match “keep 100”. The bridge recognizes the native summary wrapper and checks any segment links against this repository and session. If the evidence is missing or inconsistent, it stops before writing.
- During compaction, the host gets write permission only for numbered transcript segments (`segment_NNN.md`) and `INDEX.md` in that session’s compaction folder. The model gets no project write permission.

A recovered cancellation can have `synced=true` and `complete=false`. The history is back, but the reviewer still owes you an answer. Each side keeps its own archives.

## Install

Use macOS, Git, Node.js 22.16 or later, npm, lsof, Grok CLI and Grok Build Desktop. Sign in using Grok. The local host protocol is experimental. The reference environment uses Grok CLI 2.0.25 and Desktop 3.36.4. Try a disposable conversation after client upgrades.

Review the source before installation. These commands assume that `~/.local/bin` is already on your PATH. Keep the checkout in place. If a link exists, check the existing installation before switching versions.

```sh
git clone --branch v0.1.2 --depth 1 https://github.com/RayMoonCue/grok-bridge.git
cd grok-bridge
npm ci --ignore-scripts --no-audit --no-fund
npm test
mkdir -p "$HOME/.local/bin"
ln -s "$PWD/grok-bridge" "$HOME/.local/bin/grok-bridge"
grok-bridge --help
```

To use the skill, install the matching tag through Grok. The marketplace plugin does not install Node dependencies or modify your shell.

```sh
grok plugin install RayMoonCue/grok-bridge@v0.1.2
grok plugin details grok-bridge
```

## Bring an existing conversation to Desktop

1. Open the exact repository root under **This Mac** in Desktop, group by repository and leave the app open. A local Agent Worker is unnecessary. Desktop can separately manage its own Workers.
2. Close any CLI using the source session. Work with one idle local session at a time. Cloud and Worker session IDs cannot be converted by this command.
3. In the target repository, replace the example value with your local session UUID.

```sh
repo="$(git rev-parse --show-toplevel)"
id="your-local-session-uuid"
grok-bridge import --repo "$repo" --id "$id"
grok-bridge status --repo "$repo" --id "$id"
```

Import uses a temporary snapshot. It preserves the source and appends only compatible history. Check the sidebar under the chosen repository, expanding **More** if needed. A host receipt alone cannot confirm that your window rendered the session.

## Continue from the terminal

`read` prints the full desktop transcript. Use it only in a private terminal. To send a message, give each intended turn a unique request key and keep that key with the result. The examples below make model requests.

```sh
grok-bridge read --repo "$repo" --id "$id"
printf '%s\n' 'Summarize the previous decision.' | grok-bridge send \
  --repo "$repo" --id "$id" --request "example-followup-01" --no-tools
```

To start a different conversation, use `new` and save its returned UUID.

```sh
printf '%s\n' 'Reply with OK.' | grok-bridge new \
  --repo "$repo" --title "Bridge trial" --request "example-new-01" --no-tools
```

New sessions default to `--model grok-4.6 --effort high`. Continuations prefer explicit flags, then the model and effort saved by Desktop, then CLI settings when compatible. A selection in an unsent draft might not be saved. The bridge enables only the Read tool by default. With `--no-tools`, the bridge uses the CLI's `--verbatim` option so the model can see long text without opening a separate file. Read stays disabled and the single-turn limit stays in place. The full text counts toward the model's context window.

Wait for Desktop to finish before sending. The bridge first pulls new desktop turns into the CLI, then synchronizes the new CLI turn back to Desktop. A standalone `grok --resume` bypasses this sequence. Avoid concurrent writers. Stop on busy, queued, archived or divergent sessions.

## Interpret a receipt and recover safely

| Field | What it checks |
| --- | --- |
| `synced` | The local hosts agreed on the saved conversation. |
| `replyValid` | The CLI succeeded with nonblank text and stopped with `end_turn`. |
| `configurationVerified` | The CLI session's recorded model and reasoning effort match the request. |
| `complete` | All three checks passed. |

A synchronized turn may still be incomplete. Exit code 2 means to inspect the result. Reusing a key with identical input returns status only. Changed input is rejected. Never retry an uncertain send with a different key. Check `grok export "$id"` and the desktop history first.

Check the receipt before recovery.

- `failure` distinguishes a turn limit (`max_turns`), a CLI process failure (`cli_exit`) and an unconfirmed response (`cli_unconfirmed`). An interrupted turn can be recorded only if the CLI identifies the same session and its native request ID matches the single new turn.
- If `syncFailure` is `sync_pending`, inspect the original turn and confirm both sides are idle. With saved turn evidence, you may explicitly sync the interrupted turn as history. The reply stays incomplete even after successful recovery.
- Stop on missing evidence, changed history, an unexpected turn count or `history_diverged`. Do not force a merge. Upgrading cannot recreate missing evidence for old requests.

For an eligible recovery, use the original key. Recovery checks the saved request fingerprint and exact turn references. It never resends a prompt. Missing evidence, a replaced turn or a conflicting desktop branch stops recovery. Older completed receipts are recognized as synchronized without claiming the new checks passed.

```sh
grok-bridge recover --repo "$repo" --id "$id" --request "example-followup-01"
```

## Permissions, privacy and costs

- Bridge uses a local Unix socket, starts short-lived local agent hosts and uses lsof to check CLI database ownership. It reads and updates the selected local session through Grok. Use only trusted repositories, binaries and local sockets.
- The native Grok CLI handles authentication and network traffic. The bridge has no external API endpoint, telemetry or separate API key. It uses the local Grok installation and passes Grok's configured authentication path to native export. Installation uses GitHub and the npm registry.
- `new` and `send` send prompts, relevant conversation context and permitted tool results to Grok and may incur charges. Status, import, read and recovery issue no model prompts. Asking another agent to use the skill can consume that agent's allowance.
- Receipts in `~/.local/state/grok-bridge` contain local paths, session IDs, titles, model and usage data, request fingerprints and synchronization metadata. The bridge keeps prompt files and snapshots in private temporary directories and removes them on normal exit. Grok maintains its own session history. Keep exported transcripts, receipts and temporary files private.

## Tests

`npm test` runs offline tests for history reconciliation, receipt validation, duplicate suppression and interrupted synchronization. It does not contact a model, operate the GUI or require an account.
