# Grok Bridge

[中文使用说明](README.zh-CN.md) · [MIT license](LICENSE) · v0.1.1

Continue a local Grok CLI session in Grok Build Desktop on macOS. Import an idle conversation under its original UUID, read it from the terminal, and send the next turn after a desktop reply. Grok Bridge checks the repository and history before syncing.

This independent community project has no affiliation with xAI. The plugin provides one skill. Its companion CLI does the local work. There are no hooks, MCP servers or background sync jobs.

## Install

Use macOS, Git, Node.js 22.16 or later, npm, lsof, Grok CLI and Grok Build Desktop. Sign in using Grok. The local host protocol is experimental. The reference environment uses Grok CLI 2.0.25 and Desktop 3.36.4. Try a disposable conversation after client upgrades.

Review the source before installation. These commands assume that `~/.local/bin` is already on your PATH. Keep the checkout in place. If a link exists, check the existing installation before switching versions.

```sh
git clone --branch v0.1.1 --depth 1 https://github.com/raywang5800/grok-bridge.git
cd grok-bridge
npm ci --ignore-scripts --no-audit --no-fund
npm test
mkdir -p "$HOME/.local/bin"
ln -s "$PWD/grok-bridge" "$HOME/.local/bin/grok-bridge"
grok-bridge --help
```

To use the skill, install the matching tag through Grok. The marketplace plugin does not install Node dependencies or modify your shell.

```sh
grok plugin install raywang5800/grok-bridge@v0.1.1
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

New sessions default to `--model grok-4.6 --effort high`. Continuations prefer explicit flags, then the model and effort saved by Desktop, then CLI settings when compatible. A selection in an unsent draft might not be saved. The bridge enables only the Read tool by default. `--no-tools` denies Read and limits the CLI to a single turn.

Wait for Desktop to finish before sending. The bridge first pulls new desktop turns into the CLI, then synchronizes the new CLI turn back to Desktop. A standalone `grok --resume` bypasses this sequence. Avoid concurrent writers. Stop on busy, queued, archived or divergent sessions.

## Interpret a receipt and recover safely

| Field | What it checks |
| --- | --- |
| `synced` | The local hosts agreed on the saved conversation. |
| `replyValid` | The CLI returned nonblank text and stopped with `end_turn`. |
| `configurationVerified` | The CLI session's recorded model and reasoning effort match the request. |
| `complete` | All three checks passed. |

A synchronized turn may still be incomplete. Exit code 2 means to inspect the result. Reusing a key with identical input returns status only. Changed input is rejected. Never retry an uncertain send with a different key. Check `grok export "$id"` and the desktop history first.

If a CLI reply was recorded but desktop sync was interrupted, use the original key. Recovery checks the saved request fingerprint and exact turn references. It never resends a prompt. Missing evidence, a replaced turn or a conflicting desktop branch stops recovery. Older completed receipts are recognized as synchronized without claiming the new checks passed.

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
