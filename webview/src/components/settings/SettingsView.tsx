import { useEffect, useState, type ReactNode } from 'react';
import { useAgent } from '../../context/AgentContext';
import { ConfirmDialog } from '../shared/ConfirmDialog';
import { TextInput } from '../ui/TextInput';
import { Select } from '../ui/Select';
import { Button } from '../ui/Button';

export function SettingsView() {
  const { state, post, setToast } = useAgent();
  const c = state.config;
  const [model, setModel] = useState(String(c.model || ''));
  const [baseUrl, setBaseUrl] = useState(String(c.baseUrl || ''));
  const [maxTokens, setMaxTokens] = useState(String(c.maxTokens ?? 16384));
  const [maxToolRounds, setMaxToolRounds] = useState(String(c.maxToolRounds ?? 100));
  const [persona, setPersona] = useState(String(c.persona || 'helpful coding assistant'));
  const [tone, setTone] = useState(String(c.tone || ''));
  const [expertise, setExpertise] = useState(
    Array.isArray(c.expertise) ? c.expertise.join(', ') : String(c.expertise || '')
  );
  const [language, setLanguage] = useState(String(c.responseLanguage || 'auto'));
  const [codeStyle, setCodeStyle] = useState(String(c.codeStyle || 'follow project conventions'));
  const [confirm, setConfirm] = useState<'auto' | 'permissions' | null>(null);

  useEffect(() => {
    setModel(String(c.model || ''));
    setBaseUrl(String(c.baseUrl || ''));
    setMaxTokens(String(c.maxTokens ?? 16384));
    setMaxToolRounds(String(c.maxToolRounds ?? 100));
    setPersona(String(c.persona || 'helpful coding assistant'));
    setTone(String(c.tone || ''));
    setExpertise(Array.isArray(c.expertise) ? c.expertise.join(', ') : String(c.expertise || ''));
    setLanguage(String(c.responseLanguage || 'auto'));
    setCodeStyle(String(c.codeStyle || 'follow project conventions'));
  }, [c]);

  const saveModel = () =>
    post({
      type: 'saveSettings',
      model,
      baseUrl,
      maxTokens: Number(maxTokens) || 0,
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
  return (
    <section
      className="settings mx-auto flex w-full max-w-3xl flex-1 flex-col gap-3 overflow-y-auto p-4"
      aria-labelledby="settingsTitle"
    >
      <h2 id="settingsTitle">Settings</h2>
      <div className="section">
        <h3>API key</h3>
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
            <Button variant="primary" onClick={() => post({ type: 'setKey' })}>
              Set / Update key
            </Button>
            <Button variant="danger" onClick={() => post({ type: 'clearKey' })}>
              Remove
            </Button>
          </div>
        </div>
      </div>
      <div className="section">
        <h3>Model</h3>
        <SettingRow label="Model ID" description="NVIDIA NIM model to use.">
          <TextInput
            className="text"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            onBlur={saveModel}
          />
        </SettingRow>
        <SettingRow label="Base URL" description="OpenAI-compatible API endpoint.">
          <TextInput
            className="text"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            onBlur={saveModel}
          />
        </SettingRow>
        <SettingRow label="Max output tokens" description="Tokens per model turn (1024–65536).">
          <TextInput
            className="text narrow"
            type="number"
            min="1024"
            max="65536"
            value={maxTokens}
            onChange={(e) => setMaxTokens(e.target.value)}
            onBlur={saveModel}
          />
        </SettingRow>
        <SettingRow
          label="Max tool rounds"
          description="Max consecutive tool-calling rounds per request."
        >
          <TextInput
            className="text narrow"
            type="number"
            min="1"
            max="200"
            value={maxToolRounds}
            onChange={(e) => setMaxToolRounds(e.target.value)}
            onBlur={saveModel}
          />
        </SettingRow>
      </div>
      <div className="section">
        <h3>Behavior</h3>
        <SettingRow
          label="Auto mode"
          description="Skips individual approval prompts for file operations, terminal commands, and Git mutations. Enable only in workspaces you trust."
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
        <SettingRow label="Memory" description="Remember facts across chats in this workspace.">
          <input
            className="toggle"
            type="checkbox"
            checked={!!c.memoryEnabled}
            onChange={(e) => toggle('memoryEnabled', e.target.checked)}
          />
        </SettingRow>
        <SettingRow
          label="Remembered command permissions"
          description="Clear all saved permissions. Future command requests will ask again."
        >
          <button id="clearAllowedCommands" onClick={() => setConfirm('permissions')}>
            Clear permissions
          </button>
        </SettingRow>
        <SettingRow
          label="Save chat history"
          description="Automatically persist conversations in this workspace."
        >
          <input
            className="toggle"
            type="checkbox"
            checked={c.autoSaveChats !== false}
            onChange={(e) => toggle('autoSaveChats', e.target.checked)}
          />
        </SettingRow>
      </div>
      <div className="section">
        <h3>Assistant preferences</h3>
        <SettingRow label="Persona" description="How the assistant approaches your requests.">
          <Select
            className="text"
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
          <Select
            className="text"
            value={tone}
            onChange={(e) => setTone(e.target.value)}
            onBlur={savePersona}
          >
            <option value="">Balanced</option>
            <option value="concise and direct">Concise</option>
            <option value="detailed and explanatory">Detailed</option>
            <option value="friendly and conversational">Friendly</option>
            <option value="formal and professional">Professional</option>
          </Select>
        </SettingRow>
        <SettingRow label="Expertise" description="Primary technical focus for recommendations.">
          <Select
            className="text"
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
            className="text"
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
            className="text"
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
      {confirm === 'auto' && (
        <ConfirmDialog
          title="Enable Auto mode?"
          description="Auto mode skips approval prompts for file operations, terminal commands, and Git mutations. Nemotron may make changes without asking each time. Enable it only in workspaces you trust."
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
    <div className="row">
      <div className="label">
        <b>{label}</b>
        <span className="desc">{description}</span>
      </div>
      {children}
    </div>
  );
}
