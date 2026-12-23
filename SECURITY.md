# Security Policy

## Supported Versions

Security updates are provided for the latest release on the `main` branch (`0.3.x`).

| Version | Supported |
| --- | --- |
| `0.3.x` | Yes |
| `< 0.3.0` | No |

---

## Security Architecture & Built-In Controls

Nemotron Coding Agent is designed with defense-in-depth for running AI-assisted workflows inside VS Code:

### 1. API Key & Secret Protection
- **VS Code SecretStorage**: NVIDIA NIM API keys are stored in VS Code's encrypted `SecretStorage` (`nemotronAgent.nvidiaApiKey`), never in `settings.json`, workspace files, or webview state.
- **Log & Error Redaction**: `redactSecrets()` in `src/security.ts` masks `Bearer` tokens, `nvapi-*` keys, and `sk-*` keys before logs are written to the Output Channel (`src/logger.ts`) or surfaced in webview/notification error messages (`src/view.ts`).

### 2. Workspace & Filesystem Isolation
- **Workspace Trust**: File mutations, terminal execution, Git writes, and workspace hooks require a trusted VS Code workspace (`vscode.workspace.isTrusted` and `capabilities.untrustedWorkspaces.supported = "limited"`).
- **Path Traversal & Symlink Checks**: All workspace file tools normalize relative paths (`normalizeRelativePath`), reject absolute/UNC/drive paths and null bytes, and verify symlink-resolved real paths stay inside the workspace root (`resolveInsideWorkspace` via `fs.realpath`).
- **Sensitive File Blocklist**: `isSensitivePath()` blocks reading, editing, and context-attaching sensitive directories and files (`.ssh`, `.aws`, `.gnupg`, `.kube`, `.env`, `.env.*`, `.npmrc`, `.netrc`, `.git-credentials`, `credentials*`, `secrets.json`, private keys/certificates such as `.pem`, `.key`, `.p12`, `.pfx`, `.ppk`, `.jks`, `.keystore`).

### 3. Command Execution & Approval Boundaries
- **Explicit Approval by Default**: Terminal commands, file mutations, and Git mutations require explicit user approval (`Allow once`, `Always allow` hashed by SHA-256 in workspace state, or `Cancel`).
- **Auto Mode Guardrails**: Enabling `nemotronAgent.autoMode` requires an explicit confirmation dialog and **never** bypasses workspace trust, path traversal checks, sensitive-path protections, or high-risk command prompts (`isHighRiskCommand()` requires explicit approval for catastrophic deletions, disk/filesystem formatting, fork bombs, and remote pipe-to-shell patterns like `curl ... | sh` or `irm ... | iex`).
- **Plan Mode**: Switching to `Plan` mode removes mutating file, terminal, and memory tools from the model's tool definitions.

### 4. Webview & Network Security
- **Content Security Policy (CSP)**: The webview enforces `default-src 'none'` with a per-load cryptographic nonce (`randomBytes(18)`) for scripts.
- **IPC Validation**: `isWebviewMessage()` validates incoming webview envelopes, bounds message `type` length, rejects prototype-pollution keys (`__proto__`, `constructor`, `prototype`), and enforces a `100,000`-character cap on user prompts.
- **Markdown Sanitization**: Link rendering in `MarkdownContent.tsx` validates `href` values to allow only `http:`, `https:`, `mailto:`, `#` anchors, and relative paths—blocking `javascript:`, `data:`, `vbscript:`, and `file:` schemes.
- **SSRF & Local Web Search**: The optional local web search service binds strictly to `127.0.0.1`. `fetch_public_url` blocks private/loopback/link-local IPs (`isPrivateUrl`), embedded credentials, non-HTTP(S) schemes, and dangerous binary/executable extensions and MIME types.

---

## Reporting a Vulnerability

If you discover a security vulnerability in Nemotron Coding Agent:

1. **Do not open a public GitHub issue** with exploit details.
2. Report it privately to the maintainer via GitHub Security Advisories on [RJRYT/vscode-coding-agent](https://github.com/RJRYT/vscode-coding-agent/security/advisories) (or contact `@RJRYT` directly).
3. Include:
   - A clear description of the vulnerability and its potential impact
   - Steps to reproduce or a minimal proof of concept
   - Affected version(s) and environment details (OS, VS Code version)

We will acknowledge receipt promptly, investigate, and coordinate a fix and disclosure timeline.
