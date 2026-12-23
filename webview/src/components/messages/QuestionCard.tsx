import { useRef, useState } from 'react';
import type { QuestionItem } from '../../types/agent';
import { useAgent } from '../../context/AgentContext';
import { Button } from '../ui/Button';

export function QuestionCard({ item }: { item: QuestionItem }) {
  const { post } = useAgent();
  const [selected, setSelected] = useState<string[]>([]);
  const [customSelected, setCustomSelected] = useState(false);
  const [customText, setCustomText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const customInputRef = useRef<HTMLInputElement>(null);

  const toggleOption = (option: string) => {
    if (item.state !== 'pending' || submitting) return;
    if (item.multiSelect) {
      setSelected((prev) =>
        prev.includes(option) ? prev.filter((o) => o !== option) : [...prev, option]
      );
    } else {
      setSelected([option]);
      setCustomSelected(false);
    }
  };

  const selectCustom = () => {
    if (item.state !== 'pending' || submitting) return;
    if (item.multiSelect) {
      setCustomSelected((prev) => {
        const next = !prev;
        if (next) requestAnimationFrame(() => customInputRef.current?.focus());
        return next;
      });
    } else {
      setSelected([]);
      setCustomSelected(true);
      requestAnimationFrame(() => customInputRef.current?.focus());
    }
  };

  const hasValidAnswer =
    selected.length > 0 || (customSelected && customText.trim().length > 0);

  const submit = () => {
    if (item.state !== 'pending' || submitting || !hasValidAnswer) return;
    setSubmitting(true);
    const trimmedCustom = customSelected ? customText.trim() : '';
    post({
      type: 'questionAnswer',
      id: item.id,
      answers: selected,
      ...(trimmedCustom ? { customText: trimmedCustom } : {}),
    });
  };

  const cancel = () => {
    if (item.state !== 'pending' || submitting) return;
    setSubmitting(true);
    post({ type: 'questionAnswer', id: item.id, answers: [], cancelled: true });
  };

  const resolvedSummary =
    item.state === 'cancelled'
      ? 'Skipped'
      : [
          ...(item.selectedAnswers ?? []),
          ...(item.customText ? [`Other: ${item.customText}`] : []),
        ].join(', ') || 'Answered';

  return (
    <section
      className={`questionCard ${item.state !== 'pending' ? 'resolved' : ''}`}
      role="group"
      aria-label={`Clarifying question: ${item.question}`}
    >
      <div className="questionTitle">
        <b>{item.question}</b>
        {item.state === 'pending' && (
          <span className="desc">
            {item.multiSelect ? 'Select one or more options' : 'Select an option'}
          </span>
        )}
      </div>

      {item.state === 'pending' ? (
        <>
          <div className="questionOptions">
            {item.options.map((option) => {
              const isSelected = selected.includes(option);
              return (
                <button
                  key={option}
                  type="button"
                  className={`questionOption ${isSelected ? 'selected' : ''}`}
                  aria-pressed={isSelected}
                  onClick={() => toggleOption(option)}
                >
                  <span
                    className={`questionControl ${item.multiSelect ? 'checkbox' : 'radio'} ${isSelected ? 'checked' : ''}`}
                    aria-hidden="true"
                  />
                  <span className="questionOptionLabel">{option}</span>
                </button>
              );
            })}
            {item.allowCustom && (
              <div
                className={`questionOption customOption ${customSelected ? 'selected' : ''}`}
                onClick={() => {
                  if (!customSelected) selectCustom();
                }}
              >
                <button
                  type="button"
                  className="questionCustomToggle"
                  aria-label="Custom answer"
                  aria-pressed={customSelected}
                  onClick={(e) => {
                    e.stopPropagation();
                    selectCustom();
                  }}
                >
                  <span
                    className={`questionControl ${item.multiSelect ? 'checkbox' : 'radio'} ${customSelected ? 'checked' : ''}`}
                    aria-hidden="true"
                  />
                </button>
                <input
                  ref={customInputRef}
                  type="text"
                  className="questionCustomInput"
                  placeholder="Other (type your answer…)"
                  value={customText}
                  onFocus={() => {
                    if (!customSelected) {
                      if (!item.multiSelect) setSelected([]);
                      setCustomSelected(true);
                    }
                  }}
                  onChange={(e) => {
                    setCustomText(e.target.value);
                    if (!customSelected) {
                      if (!item.multiSelect) setSelected([]);
                      setCustomSelected(true);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && hasValidAnswer) {
                      e.preventDefault();
                      submit();
                    }
                  }}
                />
              </div>
            )}
          </div>
          <div className="questionActions">
            <Button variant="ghost" size="sm" disabled={submitting} onClick={cancel}>
              Skip
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={submitting || !hasValidAnswer}
              onClick={submit}
            >
              Submit
            </Button>
          </div>
        </>
      ) : (
        <p className="questionResolved">Answer: {resolvedSummary}</p>
      )}
    </section>
  );
}
