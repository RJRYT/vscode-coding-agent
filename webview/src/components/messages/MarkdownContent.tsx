import React, { type ComponentProps } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useAgent } from '../../context/AgentContext';
import { Button } from '../ui/Button';
import { writeClipboardText } from '../../utils/clipboard';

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
                <Button
                  size="sm"
                  className="copyBtn codeCopy"
                  aria-label="Copy code"
                  title="Copy code"
                  onClick={async () => {
                    const copied = await writeClipboardText(code);
                    setToast(
                      copied
                        ? 'Code copied.'
                        : 'Unable to copy code. Check webview clipboard permissions.',
                      copied ? 'success' : 'error'
                    );
                  }}
                >
                  Copy
                </Button>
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
