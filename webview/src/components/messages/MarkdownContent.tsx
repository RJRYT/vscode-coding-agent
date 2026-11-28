import React, { type ComponentProps } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useAgent } from '../../context/AgentContext';

export function MarkdownContent({ content }: { content: string }) {
  const { setToast } = useAgent();
  return (
    <div className="markdown-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children, ...props }: ComponentProps<'a'>) => (
            <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
              {children}
            </a>
          ),
          pre: ({ children }: ComponentProps<'pre'>) => {
            const code = React.Children.toArray(children)
              .map((child) =>
                React.isValidElement(child)
                  ? String((child.props as { children?: unknown }).children ?? '')
                  : ''
              )
              .join('');
            return (
              <div className="codeWrap">
                <pre>{children}</pre>
                <button
                  type="button"
                  className="copyBtn codeCopy"
                  aria-label="Copy code"
                  title="Copy code"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(code);
                      setToast('Code copied.', 'success');
                    } catch {
                      setToast('Unable to access the clipboard.', 'error');
                    }
                  }}
                >
                  Copy
                </button>
              </div>
            );
          },
          code: ({ className, children, ...props }: ComponentProps<'code'>) => (
            <code className={className} {...props}>
              {children}
            </code>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
