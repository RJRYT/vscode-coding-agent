import { useState } from 'react';
import type { ApprovalItem, ApprovalAction } from '../../types/agent';
import { useAgent } from '../../context/AgentContext';
import { Button } from '../ui/Button';

export function ApprovalCard({ item }: { item: ApprovalItem }) {
  const { post } = useAgent();
  const [submitting, setSubmitting] = useState(false);
  const finish = (action: ApprovalAction) => {
    if (submitting || item.state !== 'pending') return;
    setSubmitting(true);
    post({ type: 'approvalAction', id: item.id, action });
  };
  return (
    <section
      className={`approval ${item.state !== 'pending' ? 'resolved' : ''}`}
      role="group"
      aria-label={`Permission request: ${item.title}`}
    >
      <div className="approvalTitle">
        <b>{item.title}</b>
        <span className="desc">
          {item.approvalKind === 'file' ? 'Allow this file operation?' : 'Allow this command?'}
        </span>
      </div>
      {item.summary && <p className="desc">{item.summary}</p>}
      {item.path && <p className="desc path">{item.path}</p>}
      {item.approvalKind === 'file' && item.diff ? (
        <DiffView diff={item.diff} />
      ) : (
        item.command && <pre className="approvalCommand">{item.command}</pre>
      )}
      {item.state === 'pending' ? (
        <>
          <p className="approval-state">
            {item.approvalKind === 'command'
              ? 'Choose whether to allow this exact command once or remember it.'
              : 'Approval required · choose Allow once or Cancel'}
          </p>
          <div className="actions">
            <Button variant="danger" disabled={submitting} onClick={() => finish('cancel')}>
              Cancel
            </Button>
            <Button variant="primary" disabled={submitting} onClick={() => finish('allowOnce')}>
              Allow once
            </Button>
            {item.approvalKind === 'command' && (
              <Button
                variant="primary"
                disabled={submitting}
                title="Remember this exact command for future requests in this workspace"
                onClick={() => finish('allow')}
              >
                Always allow
              </Button>
            )}
          </div>
        </>
      ) : (
        <p className="approval-state">
          {item.state === 'allowed'
            ? 'Allowed · applying…'
            : item.state === 'allowedOnce'
              ? 'Allowed once · applying…'
              : item.state === 'expired'
                ? 'Approval expired'
                : 'Cancelled'}
        </p>
      )}
    </section>
  );
}
function DiffView({ diff }: { diff: string }) {
  return (
    <pre className="diffView">
      {diff.split('\n').map((line, index) => (
        <span
          key={`${index}-${line}`}
          className={`diffLine ${line.startsWith('+ ') ? 'add' : line.startsWith('- ') ? 'remove' : ''}`}
        >
          {line}
          {'\n'}
        </span>
      ))}
    </pre>
  );
}
