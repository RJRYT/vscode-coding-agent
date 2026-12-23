import { useEffect, useState, type ReactNode } from 'react';
import { useAgent } from '../../context/AgentContext';
import { ConfirmDialog } from '../shared/ConfirmDialog';
import { TextInput } from '../ui/TextInput';
import { Select } from '../ui/Select';
import { Button } from '../ui/Button';

type SettingsTab = 'all' | 'general' | 'model' | 'terminal' | 'tools' | 'advanced';

const TABS: Array<{ id: SettingsTab; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'general', label: 'General' },
  { id: 'model', label: 'Model' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'tools', label: 'Tools & Memory' },
  { id: 'advanced', label: 'Advanced' },
];

export function SettingsView() {
  const { state, post, setToast } = useAgent();
  const c = state.config;
  const [tab, setTab] = useState<SettingsTab>('all');
  const [filter, setFilter] = useState('');
  const [model, setModel] = useState(String(c.model || ''));
  const [baseUrl, setBaseUrl] = useState(String(c.baseUrl || ''));
  const [maxTokens, setMaxTokens] = useState(String(c.maxTokens ?? 16384));
  const [contextWindowTokens, setContextWindowTokens] = useState(
    String(c.contextWindowTokens ?? 128000)
  );
  const [maxToolRounds, setMaxToolRounds] = useState(String(c.maxToolRounds ?? 100));
  const [persona, setPersona] = useState(String(c.persona || 'helpful coding assistant'));
  const [tone, setTone] = useState(String(c.tone || ''));
  const [expertise, setExpertise] = useState(
    Array.isArray(c.expertise) ? c.expertise.join(', ') : String(c.expertise || '')
  );
  const [language, setLanguage] = useState(String(c.responseLanguage || 'auto'));
  const [codeStyle, setCodeStyle] = useState(String(c.codeStyle || 'follow project conventions'));
  const [confirm, setConfirm] = useState<'auto' | 'permissions' | null>(null);
  const [webSearchEnabled, setWebSearchEnabled] = useState(Boolean(c.webSearchEnabled));
  const [searxngPort, setSearxngPort] = useState(String(c.searxngPort ?? 7070));
  const searchStatus = state.websearchStatus;
  const searchMessage = state.websearchMessage;

  useEffect(() => {
    setModel(String(c.model || ''));
    setBaseUrl(String(c.baseUrl || ''));
    setMaxTokens(String(c.maxTokens ?? 16384));
    setContextWindowTokens(String(c.contextWindowTokens ?? 128000));
    setMaxToolRounds(String(c.maxToolRounds ?? 100));
    setPersona(String(c.persona || 'helpful coding assistant'));
    setTone(String(c.tone || ''));
    setExpertise(Array.isArray(c.expertise) ? c.expertise.join(', ') : String(c.expertise || ''));
    setLanguage(String(c.responseLanguage || 'auto'));
    setCodeStyle(String(c.codeStyle || 'follow project conventions'));
    setWebSearchEnabled(Boolean(c.webSearchEnabled));
    setSearxngPort(String(c.searxngPort ?? 7070));
  }, [c]);

  const saveModel = () =>
    post({
      type: 'saveSettings',
      model,
      baseUrl,
      maxTokens: Number(maxTokens) || 0,
      contextWindowTokens: Number(contextWindowTokens) || 128000,
      maxToolRounds: Number(maxToolRounds) || 0,
    });

  const savePersona = () =>
    post({
      type: 'setPerson',
      persona,
      tone,
      expertise: expertise
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean),
      responseLanguage: language,
      codeStyle,
    });

  const toggle = (
    key: 'autoMode' | 'reasoning' | 'memoryEnabled' | 'autoSaveChats',
    enabled: boolean
  ) => {
    if (key === 'autoMode') {
      if (enabled && !c.autoMode) {
        setConfirm('auto');
        return;
      }
      post({ type: 'toggleAutoMode', enabled });
    } else if (key === 'reasoning') post({ type: 'toggleReasoning', enabled });
    else if (key === 'memoryEnabled') post({ type: 'toggleMemory', enabled });
    else post({ type: 'saveSettings', autoSaveChats: enabled });
  };

  const q = filter.trim().toLowerCase();
  const showSection = (sectionTab: Exclude<SettingsTab, 'all'>, keywords: string) => {
    if (q) return keywords.toLowerCase().includes(q);
    return tab === 'all' || tab === sectionTab;
  };

  return (
    <section className="settings" aria-labelledby="settingsTitle">
      <div className="settingsHeader">
        <div className="settingsHeaderTop">
          <div>
            <h2 id="settingsTitle">Settings</h2>
            <p className="desc">Configure your model, workspace tools, terminal, and preferences.</p>
          </div>
          <TextInput
            className="settingsSearch"
            placeholder="Filter settings…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            aria-label="Filter settings"
          />
        </div>
        {!q && (
          <div className="settingsTabs" role="tablist" aria-label="Settings categories">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className={`settingsTab ${tab === t.id ? 'active' : ''}`}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {showSection(
        'general',
        'behavior auto mode reasoning thinking memory save chat history permissions'
      ) && (
        <div className="section">
          <div className="sectionHead">
            <h3>Behavior &amp; Automation</h3>
          </div>
          <SettingRow
            label="Auto mode"
            description="Skip approval prompts for file edits, terminal commands, and Git mutations in trusted workspaces."
          >
            <input
              className="toggle"
              type="checkbox"
              checked={!!c.autoMode}
              onChange={(e) => toggle('autoMode', e.target.checked)}
            />
          </SettingRow>
          <SettingRow label="Reasoning / Thinking" description="Enable Nemotron thinking mode.">
            <input
              className="toggle"
              type="checkbox"
              checked={!!c.reasoning}
              onChange={(e) => toggle('reasoning', e.target.checked)}
            />
          </SettingRow>
          <SettingRow
            label="Save chat history"
            description="Persist conversations in this workspace."
          >
            <input
              className="toggle"
              type="checkbox"
              checked={c.autoSaveChats !== false}
              onChange={(e) => toggle('autoSaveChats', e.target.checked)}
            />
          </SettingRow>
          <SettingRow
            label="Background Edit"
            description="Apply file edits without stealing focus from your active editor."
          >
            <input
              className="toggle"
              type="checkbox"
              checked={c.backgroundEdit !== false}
              onChange={(e) => post({ type: 'saveSettings', backgroundEdit: e.target.checked })}
            />
          </SettingRow>
          <SettingRow
            label="Feature Tips"
            description="Show rotating tips while Nemotron is thinking."
          >
            <input
              className="toggle"
              type="checkbox"
              checked={c.featureTips !== false}
              onChange={(e) => post({ type: 'saveSettings', featureTips: e.target.checked })}
            />
          </SettingRow>
          <SettingRow
            label="Command permissions"
            description="Clear all remembered terminal command approvals."
          >
            <Button
              size="sm"
              variant="secondary"
              id="clearAllowedCommands"
              onClick={() => setConfirm('permissions')}
            >
              Clear permissions
            </Button>
          </SettingRow>
        </div>
      )}

      {showSection(
        'general',
        'preferences persona tone expertise response language code style'
      ) && (
        <div className="section">
          <div className="sectionHead">
            <h3>Assistant Preferences</h3>
          </div>
          <SettingRow label="Persona" description="How the assistant approaches your requests.">
            <Select
              value={persona}
              onChange={(e) => setPersona(e.target.value)}
              onBlur={savePersona}
            >
              <option value="helpful coding assistant">Helpful coding assistant</option>
              <option value="senior software engineer">Senior software engineer</option>
              <option value="pragmatic pair programmer">Pragmatic pair programmer</option>
              <option value="careful code reviewer">Careful code reviewer</option>
              <option value="patient programming mentor">Patient programming mentor</option>
            </Select>
          </SettingRow>
          <SettingRow label="Tone" description="Communication style.">
            <Select value={tone} onChange={(e) => setTone(e.target.value)} onBlur={savePersona}>
              <option value="">Balanced</option>
              <option value="concise and direct">Concise</option>
              <option value="detailed and explanatory">Detailed</option>
              <option value="friendly and conversational">Friendly</option>
              <option value="formal and professional">Professional</option>
            </Select>
          </SettingRow>
          <SettingRow label="Expertise" description="Primary technical focus for recommendations.">
            <Select
              value={expertise}
              onChange={(e) => setExpertise(e.target.value)}
              onBlur={savePersona}
            >
              {expertise &&
                ![
                  'MERN Stack',
                  'React and frontend',
                  'Node.js and backend',
                  'TypeScript',
                  'DevOps and deployment',
                  'Testing and debugging',
                  'Application security',
                ].includes(expertise) && <option value={expertise}>{expertise}</option>}
              <option value="">General development</option>
              <option value="MERN Stack">MERN Stack</option>
              <option value="React and frontend">React / Frontend</option>
              <option value="Node.js and backend">Node.js / Backend</option>
              <option value="TypeScript">TypeScript</option>
              <option value="DevOps and deployment">DevOps / Deployment</option>
              <option value="Testing and debugging">Testing / Debugging</option>
              <option value="Application security">Application Security</option>
            </Select>
          </SettingRow>
          <SettingRow
            label="Response language"
            description="Language used for explanations and conversation."
          >
            <Select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              onBlur={savePersona}
            >
              <option value="auto">Automatic</option>
              <option>English</option>
              <option>Malayalam</option>
              <option>Hindi</option>
            </Select>
          </SettingRow>
          <SettingRow label="Code style" description="Preferred implementation style.">
            <Select
              value={codeStyle}
              onChange={(e) => setCodeStyle(e.target.value)}
              onBlur={savePersona}
            >
              <option value="follow project conventions">Follow project conventions</option>
              <option value="minimal focused changes">Minimal focused changes</option>
              <option value="TypeScript-first">TypeScript-first</option>
              <option value="JavaScript-first">JavaScript-first</option>
            </Select>
          </SettingRow>
        </div>
      )}

      {showSection(
        'model',
        'model id base url max output tokens context window tool rounds auto compact strategy'
      ) && (
        <div className="section">
          <div className="sectionHead">
            <h3>Model &amp; Context</h3>
          </div>
          <SettingRow label="Model ID" description="NVIDIA NIM model identifier.">
            <TextInput
              value={model}
              onChange={(e) => setModel(e.target.value)}
              onBlur={saveModel}
            />
          </SettingRow>
          <SettingRow label="Base URL" description="OpenAI-compatible API endpoint.">
            <TextInput
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              onBlur={saveModel}
            />
          </SettingRow>
          <SettingRow label="Max output tokens" description="Tokens per model turn (1024–65536).">
            <TextInput
              className="narrow"
              type="number"
              min="1024"
              max="65536"
              value={maxTokens}
              onChange={(e) => setMaxTokens(e.target.value)}
              onBlur={saveModel}
            />
          </SettingRow>
          <SettingRow
            label="Context window (tokens)"
            description="Context limit used for usage display and compaction."
          >
            <TextInput
              className="narrow"
              type="number"
              min="8192"
              max="1000000"
              value={contextWindowTokens}
              onChange={(e) => setContextWindowTokens(e.target.value)}
              onBlur={saveModel}
            />
          </SettingRow>
          <SettingRow
            label="Max tool rounds"
            description="Max consecutive tool-calling rounds per request."
          >
            <TextInput
              className="narrow"
              type="number"
              min="1"
              max="200"
              value={maxToolRounds}
              onChange={(e) => setMaxToolRounds(e.target.value)}
              onBlur={saveModel}
            />
          </SettingRow>
          <SettingRow
            label="Auto Compact"
            description="Automatically compress older history near the context limit."
          >
            <input
              className="toggle"
              type="checkbox"
              checked={c.autoCompact !== false}
              onChange={(e) => post({ type: 'saveSettings', autoCompact: e.target.checked })}
            />
          </SettingRow>
          <SettingRow
            label="Auto Compact Strategy"
            description="Controls how Auto Compact reduces context size."
          >
            <Select
              value={String(c.autoCompactStrategy || 'prune_tool_outputs')}
              onChange={(e) => post({ type: 'saveSettings', autoCompactStrategy: e.target.value })}
            >
              <option value="prune_tool_outputs">Prune older tool outputs</option>
              <option value="summarize">Summarize older turns</option>
            </Select>
          </SettingRow>
        </div>
      )}

      {showSection('model', 'usage token tracking context window prompt completion') && (
        <div className="section">
          <div className="sectionHead">
            <h3>Usage Tracking</h3>
            <span className="settingsBadge">
              {state.tokenUsage
                ? `${Math.min(100, Math.round((state.tokenUsage.totalTokens / Math.max(1, state.tokenUsage.contextLimit)) * 100))}% used`
                : 'No data'}
            </span>
          </div>
          {state.tokenUsage ? (
            <div className="usageBlock">
              <div className="usageStats">
                <div>
                  <span className="desc">Prompt</span>
                  <b>{state.tokenUsage.promptTokens.toLocaleString()}</b>
                </div>
                <div>
                  <span className="desc">Completion</span>
                  <b>{state.tokenUsage.completionTokens.toLocaleString()}</b>
                </div>
                <div>
                  <span className="desc">Total</span>
                  <b>{state.tokenUsage.totalTokens.toLocaleString()}</b>
                </div>
                <div>
                  <span className="desc">Context Limit</span>
                  <b>{state.tokenUsage.contextLimit.toLocaleString()}</b>
                </div>
              </div>
              <div className="progressTrack">
                <span
                  style={{
                    width: `${Math.min(100, Math.round((state.tokenUsage.totalTokens / Math.max(1, state.tokenUsage.contextLimit)) * 100))}%`,
                  }}
                />
              </div>
            </div>
          ) : (
            <span className="desc">
              Send a message in this session to view live prompt and completion token usage.
            </span>
          )}
        </div>
      )}

      {showSection(
        'terminal',
        'terminal execution mode shell integration timeout aggressive reuse default profile powershell bash'
      ) && (
        <div className="section">
          <div className="sectionHead">
            <h3>Terminal Execution</h3>
          </div>
          <SettingRow
            label="Execution Mode"
            description="Run commands in a streaming background process or the VS Code terminal."
          >
            <Select
              value={String(c.terminalExecutionMode || 'background')}
              onChange={(e) => post({ type: 'saveSettings', terminalExecutionMode: e.target.value })}
            >
              <option value="background">Background Exec</option>
              <option value="vscode">VS Code Terminal</option>
            </Select>
          </SettingRow>
          <SettingRow
            label="Shell integration timeout (s)"
            description="Seconds to wait for VS Code shell integration before sending commands."
          >
            <TextInput
              className="narrow"
              type="number"
              min="2"
              max="60"
              defaultValue={String(c.shellIntegrationTimeout ?? 10)}
              onBlur={(e) =>
                post({
                  type: 'saveSettings',
                  shellIntegrationTimeout: Math.max(2, Math.min(60, Number(e.target.value) || 10)),
                })
              }
            />
          </SettingRow>
          <SettingRow
            label="Aggressive terminal reuse"
            description="Reuse existing idle terminal windows even if their working directory differs."
          >
            <input
              className="toggle"
              type="checkbox"
              checked={Boolean(c.aggressiveTerminalReuse)}
              onChange={(e) =>
                post({ type: 'saveSettings', aggressiveTerminalReuse: e.target.checked })
              }
            />
          </SettingRow>
          <SettingRow
            label="Default Terminal Profile"
            description="Profile used when launching commands in VS Code Terminal mode."
          >
            <Select
              value={String(c.defaultTerminalProfile || 'Default')}
              onChange={(e) =>
                post({ type: 'saveSettings', defaultTerminalProfile: e.target.value })
              }
            >
              <option value="Default">Default</option>
              <option value="PowerShell 7">PowerShell 7</option>
              <option value="Windows PowerShell">Windows PowerShell</option>
              <option value="Command Prompt">Command Prompt</option>
              <option value="WSL Bash">WSL Bash</option>
              <option value="Git Bash">Git Bash</option>
            </Select>
          </SettingRow>
        </div>
      )}

      {showSection('tools', 'web search port status check health') && (
        <div className="section">
          <div className="sectionHead">
            <h3>Web Search</h3>
            <span
              className={`settingsBadge ${
                !webSearchEnabled
                  ? ''
                  : searchStatus === 'ok'
                    ? 'ok'
                    : searchStatus === 'error'
                      ? 'error'
                      : 'warn'
              }`}
            >
              {!webSearchEnabled
                ? 'Disabled'
                : searchStatus === 'ok'
                  ? 'Ready'
                  : searchStatus === 'checking'
                    ? 'Starting…'
                    : searchStatus === 'error'
                      ? 'Unavailable'
                      : 'Enabled'}
            </span>
          </div>
          <SettingRow
            label="Enable web search"
            description="Automatically start and verify the built-in web search service."
          >
            <input
              className="toggle"
              type="checkbox"
              checked={webSearchEnabled}
              onChange={(e) => {
                setWebSearchEnabled(e.target.checked);
                post({
                  type: 'saveSettings',
                  webSearchEnabled: e.target.checked,
                  searxngPort: Number(searxngPort) || 7070,
                });
              }}
            />
          </SettingRow>
          <SettingRow
            label="Service port"
            description="Local port used by the web search service (default 7070)."
          >
            <TextInput
              className="narrow"
              type="number"
              min="1024"
              max="65535"
              value={searxngPort}
              onChange={(e) => setSearxngPort(e.target.value)}
              onBlur={() =>
                post({
                  type: 'saveSettings',
                  webSearchEnabled,
                  searxngPort: Number(searxngPort) || 7070,
                })
              }
            />
          </SettingRow>
          <div className="keyActions">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => post({ type: 'websearch_health' })}
            >
              Check status
            </Button>
            {searchStatus === 'checking' && <span className="desc">Starting &amp; verifying…</span>}
            {searchStatus === 'ok' && <span className="statusText ok">✓ Web search ready</span>}
            {searchStatus === 'error' && (
              <span className="statusText error">
                ✗ {searchMessage || 'Web search unavailable'}
              </span>
            )}
          </div>
        </div>
      )}

      {showSection('tools', 'workspace memory facts cross session') && (
        <div className="section">
          <div className="sectionHead">
            <h3>Workspace Memory</h3>
            <span className="settingsBadge">{state.memoryFacts.length} facts</span>
          </div>
          <SettingRow
            label="Cross-session memory"
            description="Remember durable preferences and project conventions across chats."
          >
            <input
              className="toggle"
              type="checkbox"
              checked={!!c.memoryEnabled}
              onChange={(e) => toggle('memoryEnabled', e.target.checked)}
            />
          </SettingRow>
          {state.memoryFacts.length > 0 && (
            <div className="memoryList">
              {state.memoryFacts.map((fact, idx) => (
                <div className="memoryItem" key={`${idx}-${fact.slice(0, 24)}`}>
                  <span>{fact}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label="Remove memory fact"
                    onClick={() => post({ type: 'deleteMemoryFact', index: idx })}
                  >
                    ×
                  </Button>
                </div>
              ))}
            </div>
          )}
          {state.memoryFacts.length > 0 && (
            <div className="keyActions">
              <Button size="sm" variant="danger" onClick={() => post({ type: 'clearMemory' })}>
                Clear all memory
              </Button>
            </div>
          )}
        </div>
      )}

      {showSection('advanced', 'checkpoints rollback lifecycle hooks') && (
        <div className="section">
          <div className="sectionHead">
            <h3>Checkpoints &amp; Hooks</h3>
          </div>
          <SettingRow
            label="Checkpoints"
            description="Save pre-turn file snapshots for one-click rollback."
          >
            <input
              className="toggle"
              type="checkbox"
              checked={c.checkpointsEnabled !== false}
              onChange={(e) => post({ type: 'saveSettings', checkpointsEnabled: e.target.checked })}
            />
          </SettingRow>
          <SettingRow
            label="Lifecycle Hooks"
            description="Run .vscode/nemotron-hooks.json hooks in trusted workspaces."
          >
            <input
              className="toggle"
              type="checkbox"
              checked={Boolean(c.hooksEnabled)}
              onChange={(e) => post({ type: 'saveSettings', hooksEnabled: e.target.checked })}
            />
          </SettingRow>
        </div>
      )}

      {showSection('general', 'api key nvidia secret storage key') && (
        <div className="section">
          <div className="sectionHead">
            <h3>API Key</h3>
            <span className={`settingsBadge ${state.hasApiKey ? 'ok' : 'warn'}`}>
              {state.hasApiKey ? 'Configured' : 'Not set'}
            </span>
          </div>
          <div className="keySettings">
            <div>
              <b>
                {state.hasApiKey
                  ? 'NVIDIA API key is configured.'
                  : 'NVIDIA API key is not configured.'}
              </b>
              <span className="desc">Stored securely in VS Code Secret Storage.</span>
            </div>
            <div className="keyActions">
              <Button size="sm" variant="primary" onClick={() => post({ type: 'setKey' })}>
                Set / Update key
              </Button>
              <Button
                size="sm"
                variant="danger"
                disabled={!state.hasApiKey}
                onClick={() => post({ type: 'clearKey' })}
              >
                Remove
              </Button>
            </div>
          </div>
        </div>
      )}

      {confirm === 'auto' && (
        <ConfirmDialog
          title="Enable Auto mode?"
          description="Auto mode skips approval prompts for file operations, terminal commands, and Git mutations. Enable it only in workspaces you trust."
          confirmLabel="Enable Auto mode"
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            post({ type: 'toggleAutoMode', enabled: true });
            setConfirm(null);
          }}
        />
      )}
      {confirm === 'permissions' && (
        <ConfirmDialog
          title="Clear remembered permissions?"
          description="All remembered command permissions will be removed. Future command requests will ask for approval again."
          confirmLabel="Clear permissions"
          danger
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            post({ type: 'clearAllowedCommands' });
            setConfirm(null);
            setToast('Remembered command permissions cleared.', 'success');
          }}
        />
      )}
    </section>
  );
}

function SettingRow({
  label,
  description,
  children,
}: {
  label: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="settingRow">
      <div className="label">
        <b>{label}</b>
        <span className="desc">{description}</span>
      </div>
      <div className="settingControl">{children}</div>
    </div>
  );
}
