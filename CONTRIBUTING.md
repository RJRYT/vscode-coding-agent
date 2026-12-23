# Contributing to Nemotron Coding Agent

Thank you for your interest in contributing to **Nemotron Coding Agent**! This guide covers local setup, project structure, coding standards, and how to submit changes.

---

## Prerequisites

- **Node.js**: 20 or newer
- **npm**: bundled with Node.js
- **VS Code**: `1.95.0` or newer (for running the Extension Development Host)
- **Git**: for version control and commit-message tests

---

## Getting Started

1. **Fork and clone** the repository:
   ```sh
   git clone https://github.com/RJRYT/vscode-coding-agent.git
   cd vscode-coding-agent
   ```
2. **Install dependencies**:
   ```sh
   npm install
   ```
3. **Verify your baseline**:
   ```sh
   npm run lint
   npm run compile
   npm test
   ```
4. **Run in VS Code**: Open the repository in VS Code and press **F5** to launch an Extension Development Host with the extension loaded.

---

## Project Structure

```text
├── src/                  # VS Code extension host (TypeScript)
│   ├── extension.ts      # Activation, commands, configuration listeners
│   ├── view.ts           # WebviewViewProvider, IPC routing, approvals, state sync
│   ├── agent.ts          # AgentLoop, streaming rounds, compaction, checkpoints
│   ├── model.ts          # OpenAI-compatible NVIDIA NIM streaming client
│   ├── tools.ts          # Tool definitions and runtime execution
│   ├── toolDispatcher.ts # Parallel/serial tool execution & hooks
│   ├── fileManager.ts    # Anchor-verified workspace file edits & diff previews
│   ├── security.ts       # Path validation, sensitive-file checks, command & secret guards
│   ├── searxngManager.ts # Local web search lifecycle management
│   └── ...
├── webview/              # React + Vite + Tailwind webview UI
│   └── src/
│       ├── components/   # Chat feed, WYSIWYG composer, tool cards, settings, modals
│       ├── context/      # Reducer and extension-host message state
│       └── utils/        # ANSI parsing, clipboard, helpers
├── tests/                # Vitest unit & integration tests
├── resources/            # System prompt template
└── scripts/              # Build cleanup and resource-copy scripts
```

---

## Development Scripts

| Script | Purpose |
| --- | --- |
| `npm run compile` | Clean `dist/`, typecheck webview, build Vite bundle, compile extension TS, copy resources |
| `npm run watch` | Watch-mode TypeScript compilation for `src/` |
| `npm run watch:webview` | Watch-mode Vite build for `webview/` |
| `npm run typecheck:webview` | Type-check the React webview separately |
| `npm test` | Run the Vitest suite (`tests/` and `webview/tests/`) |
| `npm run lint` | Run ESLint across `src/**/*.ts` |
| `npm run format` | Format source, webview, tests, and config files with Prettier |
| `npm run format:check` | Check formatting without modifying files |
| `npm run package` | Build and package a `.vsix` archive via `@vscode/vsce` |

---

## Coding & Security Guidelines

- **Keep changes focused**: Follow existing patterns and avoid duplicating logic across `src/` and `webview/src/`.
- **Preserve security boundaries**:
  - Any new file I/O tool must use `resolveWorkspaceTarget`, `resolveInsideWorkspace`, and `isSensitivePath` from `src/security.ts`.
  - Never log API keys, bearer tokens, or raw user secrets; use `redactSecrets()` when surfacing errors or logs.
  - Validate all new webview messages in `src/view.ts` / `src/protocol.ts` and sanitize any rendered URLs or HTML in `webview/src/`.
  - Respect `Plan` mode (`agentMode === 'plan'`) and `vscode.workspace.isTrusted` for any mutating capability.
- **Keep docs & tests in sync**: Add or update Vitest tests in `tests/` or `webview/tests/` for new behavior, and update `package.json` / `README.md` if you add commands or settings.

---

## Pull Request Checklist

Before opening a pull request, ensure:

1. `npm run lint` passes with zero errors.
2. `npm run compile` completes cleanly (including webview typecheck and build).
3. `npm test` passes all tests.
4. `npm run format:check` passes (or run `npm run format`).
5. Your PR description clearly explains the problem, approach, and verification steps.
