# Nemotron Coding Agent for VS Code

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![VS Code](https://img.shields.io/badge/VS%20Code-1.95%2B-blue)](https://code.visualstudio.com/)
[![Version](https://img.shields.io/badge/version-0.3.3-blue)](https://github.com/RJRYT/vscode-coding-agent/releases)

A workspace-aware AI coding agent for Visual Studio Code powered by **NVIDIA Nemotron** (or any OpenAI-compatible NIM endpoint). Inspect codebases, plan changes safely, apply anchor-verified diffs, run terminal commands with live ANSI streaming, manage Git workflows, and search the web—directly from the VS Code sidebar.

---

## Table of Contents

- [Key Features](#key-features)
- [Requirements](#requirements)
- [Installation](#installation)
- [Quick Start](#quick-start)
- [Modes & Controls](#modes--controls)
- [Rich Composer (`@` Context & `/` Commands)](#rich-composer--context---commands)
- [Built-In Agent Tools](#built-in-agent-tools)
- [Commands & Shortcuts](#commands--shortcuts)
- [Configuration Reference](#configuration-reference)
- [Security & Privacy](#security--privacy)
- [Development](#development)
- [Contributing](#contributing)
- [License](#license)

---

## Key Features

- **Streaming Chat & Reasoning (`Think`)**: Real-time streaming responses with collapsible reasoning blocks, token/context-window tracking, and automatic history compaction (`Auto Compact`).
- **Plan / Act Modes**: Switch between **Plan** mode (read-only workspace inspection and architecture planning) and **Act** mode (full editing, Git, and terminal execution).
- **Anchor-Verified File Edits**: Edits are validated against exact source snapshots (including unsaved editor buffers), previewed with inline diffs, applied as undoable workspace edits, and optionally executed in the background without stealing focus.
- **Checkpoints & Rollback**: Automatically snapshots modified files before agent turns so you can restore earlier states with one click.
- **Live Terminal Execution**: Run commands via a streaming background runner or the VS Code integrated terminal with ANSI color rendering, process-tree cancellation, and configurable shell profiles.
- **Git Integration & AI Commit Messages**: Inspect status, diffs, logs, branches, stashes, and tags; perform guarded Git mutations; or generate commit messages directly from the Source Control title bar.
- **Rich WYSIWYG Composer**:
  - Inline `@` context pills (`@ActiveFile`, `@SelectedCode`, `@Problems`, `@OpenTabs`, `@GitDiff`, `@Terminal`, and workspace files) with keyboard navigation.
  - Inline `/` slash commands (`/plan`, `/explain`, `/fix`, `/refactor`, `/test`, `/doc`, `/review`, `/commit-changes`, `/commit-staged`).
  - Per-chat draft auto-saving across reloads and inline prompt editing/resending.
- **Interactive Clarification (`ask_question`)**: The agent can pause to ask structured multi-option or free-text questions when requirements are ambiguous.
- **Built-In Web Search & URL Fetching**: Optional local web search service (auto-started and verified on `127.0.0.1`) and SSRF-protected `fetch_public_url`.
- **Workspace Memory & Hooks**: Remember durable project conventions across chats (`memory_manager`) and run custom workspace hooks (`.vscode/nemotron-hooks.json`) in trusted workspaces.
- **VS Code Theme Native**: Responsive container-aware UI with compact icon-only controls for narrow sidebars, floating scroll navigation, and full VS Code theme synchronization.

---

## Requirements

- **VS Code**: `1.95.0` or newer
- **NVIDIA API Key**: Access to NVIDIA NIM (`https://integrate.api.nvidia.com/v1`) or a compatible OpenAI-style endpoint
- **Trusted Workspace**: Required for file edits, terminal execution, hooks, and Git write operations
- **Node.js 20+**: Only required if building or testing the extension from source

---

## Installation

### From the VS Code Marketplace

Search for **Nemotron Coding Agent** (`rjryt.nemotron-coding-agent`) in the VS Code Extensions view, or install from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=rjryt.nemotron-coding-agent).

### From a `.vsix` Package

1. Download the `.vsix` release from [GitHub Releases](https://github.com/RJRYT/vscode-coding-agent/releases).
2. Open the Extensions view in VS Code (`Ctrl+Shift+X`).
3. Click **`...` → Install from VSIX...** and select the downloaded file.

---

## Quick Start

1. Open a project folder in VS Code and **trust the workspace** when prompted.
2. Click the **Nemotron Agent** icon in the Activity Bar.
3. Click **Set API Key** (or run `Nemotron Agent: Set NVIDIA API Key`) and paste your NVIDIA NIM API key. Keys are stored in **VS Code Secret Storage**.
4. Type `@` to attach workspace context or `/` to trigger a workflow command, then press `Enter` to send.

---

## Modes & Controls

| Control | Behavior |
| --- | --- |
| **Plan / Act** | **Plan** restricts the agent to read-only inspection, web search, and `ask_question`. **Act** enables all configured workspace tools. |
| **Auto** | Skips per-operation approval prompts for supported file, terminal, and Git actions. Requires explicit confirmation to enable and still prompts for high-risk commands. |
| **Think** | Toggles Nemotron step-by-step reasoning (`chat_template_kwargs.enable_thinking`). |
| **Stop (`Escape`)** | Aborts the active model stream and terminates any running background process tree. |

---

## Rich Composer (`@` Context & `/` Commands)

### Context Mentions (`@`)

Type `@` in the composer (use `↑`/`↓` and `Enter`/`Tab` to select):

- `@ActiveFile` — Currently open editor file
- `@SelectedCode` — Highlighted selection in the active editor
- `@Problems` — Workspace diagnostics (errors and warnings)
- `@OpenTabs` — List of open editor tabs
- `@GitDiff` — Staged and unstaged Git changes
- `@Terminal` — Recent terminal output
- **Workspace Files** — Fuzzy-search workspace files (excluding sensitive paths)

### Slash Commands (`/`)

Type `/` in the composer:

- `/plan` — Design a step-by-step plan before editing
- `/explain` — Break down logic, execution flow, and key functions
- `/fix` — Diagnose issues and propose focused fixes
- `/refactor` — Improve structure without changing behavior
- `/test` — Add unit tests matching the project framework
- `/doc` — Add concise docstrings and usage examples
- `/review` — Audit correctness, security, and performance
- `/commit-changes` — Stage and commit working tree changes
- `/commit-staged` — Commit currently staged changes

---

## Built-In Agent Tools

- **Workspace Inspection**: `list_workspace_files`, `read_file`, `read_files`, `get_active_editor_context`, `search_workspace`
- **File & Folder Mutations** *(Act mode)*: `propose_file_edit`, `create_folder`, `delete_file`, `delete_folder`, `move_path`
- **Execution & Git**: `run_terminal_command` *(Act mode)*, `git_manager` *(read-only actions available in Plan mode; mutations require Act mode)*
- **Web & Knowledge**: `websearch`, `websearch_health`, `fetch_public_url`, `memory_manager` *(Act mode)*, `ask_question`

---

## Commands & Shortcuts

| Command ID | Title | Location |
| --- | --- | --- |
| `nemotronAgent.setApiKey` | Nemotron Agent: Set NVIDIA API Key | Command Palette |
| `nemotronAgent.clearApiKey` | Nemotron Agent: Clear NVIDIA API Key | Command Palette |
| `nemotronAgent.newChat` | Nemotron Agent: New Chat | Chat View Title Bar / Command Palette |
| `nemotronAgent.focus` | Nemotron Agent: Focus Chat | Command Palette |
| `nemotronAgent.generateCommitMessage` | Nemotron Agent: Generate Git Commit Message | Source Control Title Bar |
| `nemotronAgent.askAboutSelection` | Nemotron Agent: Ask About Selection | Editor Right-Click Context Menu |
| `nemotronAgent.exportChat` | Nemotron Agent: Export Chat | Chat View Title Bar |

**Composer Keyboard Shortcuts:**
- `Enter` — Send message (or select highlighted `@` / `/` menu item)
- `Shift+Enter` — Insert newline
- `Escape` — Close menus or stop active generation

---

## Configuration Reference

All settings are under **Settings → Extensions → Nemotron Agent** (`nemotronAgent.*`):

| Setting | Default | Description |
| --- | --- | --- |
| `model` | `nvidia/nemotron-3.5-super-vl-120b-a12b` | NVIDIA NIM model ID |
| `baseUrl` | `https://integrate.api.nvidia.com/v1` | OpenAI-compatible API base URL |
| `maxTokens` | `16384` | Maximum output tokens per turn (`1024–65536`) |
| `reasoning` | `true` | Enable Nemotron thinking/reasoning |
| `maxToolRounds` | `100` | Maximum consecutive tool-calling rounds (`1–200`) |
| `agentMode` | `act` | `act` (full tools) or `plan` (read-only planning) |
| `autoMode` | `false` | Skip standard tool approval prompts in trusted workspaces |
| `persona` | `helpful coding assistant` | Behavioral persona |
| `tone` | `""` | Preferred response tone (e.g., `concise`, `detailed`) |
| `expertise` | `[]` | Areas of expertise for personalization |
| `responseLanguage` | `auto` | `auto`, `English`, `Malayalam`, or `Hindi` |
| `codeStyle` | `follow project conventions` | Preferred coding style |
| `memoryEnabled` | `true` | Remember durable facts across chats in the workspace |
| `autoSaveChats` | `true` | Persist chat history in workspace state |
| `contextWindowTokens` | `128000` | Context window size for usage display and auto-compaction |
| `autoCompact` | `true` | Automatically compact history near context limits |
| `autoCompactStrategy` | `prune_tool_outputs` | `prune_tool_outputs` or `summarize` |
| `webSearchEnabled` | `false` | Enable built-in local web search service |
| `searxngPort` | `7070` | Local port for built-in web search (`1024–65535`) |
| `fetchMaxBytes` | `4194304` | Max bytes returned by `fetch_public_url` (`1KB–10MB`) |
| `terminalExecutionMode` | `background` | `background` (streaming) or `vscode` (integrated terminal) |
| `shellIntegrationTimeout` | `10` | Seconds to wait for VS Code shell integration (`2–60`) |
| `aggressiveTerminalReuse` | `false` | Reuse idle VS Code terminals across directories |
| `defaultTerminalProfile` | `Default` | `Default`, `PowerShell 7`, `Windows PowerShell`, `Command Prompt`, `WSL Bash`, `Git Bash` |
| `backgroundEdit` | `true` | Apply file edits without stealing editor focus |
| `featureTips` | `true` | Show rotating feature tips while thinking |
| `checkpointsEnabled` | `true` | Save file checkpoints before agent turns |
| `hooksEnabled` | `false` | Enable `.vscode/nemotron-hooks.json` in trusted workspaces |

---

## Security & Privacy

- **Secret Storage**: API keys are stored exclusively in VS Code `SecretStorage` and redacted from logs and error messages.
- **Workspace & Path Guards**: File operations validate workspace-relative paths, resolve symlinks via `realpath`, and block sensitive files (`.env*`, `.ssh`, `.aws`, private keys, etc.).
- **High-Risk Command Gate**: Catastrophic and remote-pipe-to-shell commands require explicit approval even when Auto mode is enabled.
- **Webview Hardening**: Strict nonce-based CSP, prototype-pollution checks on IPC messages, and URL scheme sanitization in Markdown rendering.

For full details and vulnerability reporting instructions, see [SECURITY.md](SECURITY.md).

---

## Development

```sh
npm install
npm run lint
npm run compile
npm test
```

- Press **F5** in VS Code to launch an Extension Development Host.
- Run `npm run package` to build a `.vsix` package.
- Run `npm run format:check` to verify formatting.

See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines and architecture notes.

---

## Contributing

Contributions, bug reports, and feature ideas are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## License

Distributed under the MIT License. See [LICENSE](LICENSE).
