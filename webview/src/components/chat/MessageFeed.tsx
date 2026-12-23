import { useCallback, useEffect, useRef, useState } from 'react';
import { useAgent } from '../../context/AgentContext';
import { MessageItem } from '../messages/MessageItem';
import { Icon } from '../shared/Icon';

export function MessageFeed() {
  const { state } = useAgent();
  const feed = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<number | null>(null);
  const hoveringNav = useRef(false);
  const latestAssistantId = [...state.timeline]
    .reverse()
    .find((item) => item.kind === 'assistant')?.id;
  const followOutput = useRef(true);

  const [navVisible, setNavVisible] = useState(false);
  const [canUp, setCanUp] = useState(false);
  const [canDown, setCanDown] = useState(false);
  const [promptStats, setPromptStats] = useState<{ current: number; total: number }>({
    current: 0,
    total: 0,
  });

  const scheduleHide = useCallback(() => {
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      if (!hoveringNav.current) setNavVisible(false);
    }, 1800);
  }, []);

  const measureScroll = useCallback(
    (reveal = false) => {
      const node = feed.current;
      if (!node) return;
      const scrollable = node.scrollHeight - node.clientHeight > 40;
      const up = node.scrollTop > 32;
      const down = node.scrollHeight - node.scrollTop - node.clientHeight > 32;
      followOutput.current = node.scrollHeight - node.scrollTop - node.clientHeight < 96;
      setCanUp(up);
      setCanDown(down);

      const prompts = Array.from(node.querySelectorAll<HTMLElement>('[data-user-prompt]'));
      let current = 0;
      const viewTop = node.scrollTop + 24;
      for (let i = 0; i < prompts.length; i++) {
        if (prompts[i].offsetTop <= viewTop) current = i + 1;
      }
      setPromptStats({ current, total: prompts.length });

      if (scrollable && reveal) {
        setNavVisible(true);
        scheduleHide();
      } else if (!scrollable) {
        setNavVisible(false);
      }
    },
    [scheduleHide]
  );

  useEffect(() => {
    const node = feed.current;
    if (!node) return;
    if (followOutput.current) {
      node.scrollTo({ top: node.scrollHeight, behavior: 'auto' });
    }
    measureScroll(false);
  }, [state.timeline, measureScroll]);

  useEffect(() => {
    return () => {
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    };
  }, []);

  const scrollToTop = () => {
    feed.current?.scrollTo({ top: 0, behavior: 'smooth' });
    scheduleHide();
  };

  const scrollToBottom = () => {
    const node = feed.current;
    if (!node) return;
    followOutput.current = true;
    node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' });
    scheduleHide();
  };

  const jumpPrompt = (direction: -1 | 1) => {
    const node = feed.current;
    if (!node) return;
    const prompts = Array.from(node.querySelectorAll<HTMLElement>('[data-user-prompt]'));
    if (!prompts.length) return;
    const currentTop = node.scrollTop;
    let target: HTMLElement | undefined;
    if (direction === -1) {
      for (let i = prompts.length - 1; i >= 0; i--) {
        if (prompts[i].offsetTop < currentTop - 16) {
          target = prompts[i];
          break;
        }
      }
      if (!target) target = prompts[0];
    } else {
      for (let i = 0; i < prompts.length; i++) {
        if (prompts[i].offsetTop > currentTop + 24) {
          target = prompts[i];
          break;
        }
      }
      if (!target) target = prompts[prompts.length - 1];
    }
    if (target) {
      node.scrollTo({ top: Math.max(0, target.offsetTop - 12), behavior: 'smooth' });
    }
    scheduleHide();
  };

  return (
    <div
      className="feedWrap"
      onMouseMove={() => {
        const node = feed.current;
        if (node && node.scrollHeight - node.clientHeight > 40) {
          setNavVisible(true);
          scheduleHide();
        }
      }}
    >
      <div
        className="feed"
        id="feed"
        ref={feed}
        onScroll={() => measureScroll(true)}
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

      {state.timeline.length > 0 && (canUp || canDown) && (
        <nav
          className={`feedNav ${navVisible ? 'visible' : ''}`}
          aria-label="Chat scroll navigation"
          onMouseEnter={() => {
            hoveringNav.current = true;
            setNavVisible(true);
            if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
          }}
          onMouseLeave={() => {
            hoveringNav.current = false;
            scheduleHide();
          }}
        >
          <button
            type="button"
            className="feedNavBtn"
            title="Scroll to top"
            aria-label="Scroll to top"
            disabled={!canUp}
            onClick={scrollToTop}
          >
            <Icon name="scrollTop" size={14} />
          </button>
          {promptStats.total > 1 && (
            <>
              <button
                type="button"
                className="feedNavBtn"
                title="Previous user prompt"
                aria-label="Previous user prompt"
                disabled={!canUp}
                onClick={() => jumpPrompt(-1)}
              >
                <Icon name="chevronUp" size={14} />
              </button>
              <span className="feedNavCount" title="Current user prompt">
                {promptStats.current}/{promptStats.total}
              </span>
              <button
                type="button"
                className="feedNavBtn"
                title="Next user prompt"
                aria-label="Next user prompt"
                disabled={!canDown}
                onClick={() => jumpPrompt(1)}
              >
                <Icon name="chevronDown" size={14} />
              </button>
            </>
          )}
          <button
            type="button"
            className="feedNavBtn"
            title="Scroll to bottom"
            aria-label="Scroll to bottom"
            disabled={!canDown}
            onClick={scrollToBottom}
          >
            <Icon name="scrollBottom" size={14} />
          </button>
        </nav>
      )}
    </div>
  );
}
