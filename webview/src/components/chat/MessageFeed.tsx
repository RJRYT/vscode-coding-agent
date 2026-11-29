import { useEffect, useRef } from 'react';
import { useAgent } from '../../context/AgentContext';
import { MessageItem } from '../messages/MessageItem';

export function MessageFeed() {
  const { state } = useAgent();
  const feed = useRef<HTMLDivElement>(null);
  const latestAssistantId = [...state.timeline]
    .reverse()
    .find((item) => item.kind === 'assistant')?.id;
  const followOutput = useRef(true);
  useEffect(() => {
    const node = feed.current;
    if (!node || !followOutput.current) return;
    node.scrollTo({ top: node.scrollHeight, behavior: 'auto' });
  }, [state.timeline]);
  const updateScrollIntent = () => {
    const node = feed.current;
    if (!node) return;
    followOutput.current = node.scrollHeight - node.scrollTop - node.clientHeight < 96;
  };
  return (
    <div
      className="feed flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto"
      id="feed"
      ref={feed}
      onScroll={updateScrollIntent}
      aria-live="off"
    >
      {state.timeline.length === 0 ? (
        <div className="welcome" id="welcome">
          <h2>What are we building?</h2>
          <p>
            Ask me to understand your codebase, fix bugs, implement features, or run checks. I’ll
            ask before editing files or running commands.
          </p>
          <div className="suggestions">
            {[
              [
                'Explore architecture',
                'Explore this codebase and explain its architecture, key modules, and main data flows.',
              ],
              [
                'Find bugs',
                'Inspect the codebase for likely bugs, edge cases, and runtime errors. Explain the findings and suggest focused fixes.',
              ],
              [
                'Review project',
                'Review this project for correctness, maintainability, performance, accessibility, and security. Prioritize actionable improvements.',
              ],
              [
                'Add a feature',
                'Inspect the existing architecture and implement the next logical improvement while following the project conventions.',
              ],
              [
                'Write tests',
                'Identify important untested behavior and add focused automated tests using the project’s existing test framework.',
              ],
              [
                'Improve performance',
                'Profile the likely performance bottlenecks from the code and implement measurable, low-risk optimizations.',
              ],
              [
                'Explain this project',
                'Give me a practical guide to running, building, testing, and understanding this project.',
              ],
              [
                'Check security',
                'Audit the code for security issues, unsafe input handling, secrets exposure, and insecure dependencies.',
              ],
              [
                'Fix failing tests',
                'Run the relevant test suite, diagnose failures, and fix the underlying causes without weakening the tests.',
              ],
              [
                'Document APIs',
                'Inspect the public APIs and add concise documentation and useful usage examples.',
              ],
              [
                'Refactor safely',
                'Identify duplicated or overly complex code and refactor it into reusable modules without changing behavior.',
              ],
              [
                'Prepare release',
                'Review the project for release readiness: tests, build, configuration, documentation, and packaging.',
              ],
            ].map(([label, prompt]) => (
              <button
                key={label}
                onClick={() =>
                  window.dispatchEvent(
                    new CustomEvent('nemotron:restorePrompt', { detail: prompt })
                  )
                }
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      ) : (
        state.timeline.map((item) => (
          <MessageItem key={item.id} item={item} latestAssistantId={latestAssistantId} />
        ))
      )}
    </div>
  );
}
