import { useEffect, useMemo, useState } from 'react';
import { useAgent } from '../../context/AgentContext';
import { Icon } from '../shared/Icon';
import { ConfirmDialog } from '../shared/ConfirmDialog';
import { IconButton } from '../ui/IconButton';
import { TextInput } from '../ui/TextInput';
import { Button } from '../ui/Button';

export function ChatListView() {
  const { state, post, navigate, setToast } = useAgent();
  useEffect(() => {
    post({ type: 'refreshChats' });
  }, [post]);
  const [query, setQuery] = useState('');
  const [renameId, setRenameId] = useState<string | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const shown = useMemo(
    () =>
      state.chats.filter(
        (chat) =>
          !query ||
          `${chat.title} ${chat.preview || ''}`.toLowerCase().includes(query.toLowerCase())
      ),
    [state.chats, query]
  );
  const selected = state.chats.find((chat) => chat.id === deleteId);
  const openChat = (id: string) => {
    if (state.busy && id !== state.currentChatId) {
      setToast(
        'The current request is still running. Return to it or stop it before switching chats.',
        'info'
      );
      return;
    }
    navigate('chat');
    if (id !== state.currentChatId) post({ type: 'loadChat', id });
  };
  return (
    <section className="chatListView flex-1 overflow-auto">
      <div className="chatListInner mx-auto w-full max-w-3xl">
        <div className="chatListHead">
          <div>
            <h2>Your chats</h2>
            <p>Continue a previous task or start something new.</p>
          </div>
        </div>
        {state.busy && (
          <button type="button" className="activeTaskBanner" onClick={() => navigate('chat')}>
            <span className="activeTaskPulse" />
            <span className="activeTaskCopy">
              <b>Agent is working</b>
              <small>
                {state.status || 'Processing your request…'} · Click to return to the conversation
              </small>
            </span>
            <Icon name="chevronRight" />
          </button>
        )}
        <TextInput
          className="search"
          placeholder="Search chats…"
          autoComplete="off"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Search chats"
        />
        <div className="list flex flex-1 flex-col gap-1 overflow-auto">
          <div id="chatList">
            {state.chatsLoading ? (
              <div className="chatSkeletonList" aria-label="Loading chats">
                {Array.from({ length: 5 }, (_, index) => (
                  <div className="chatSkeleton" key={index}>
                    <span />
                    <i />
                    <b />
                  </div>
                ))}
              </div>
            ) : shown.length === 0 ? (
              <div className="empty">
                {query
                  ? 'No chats match your search.'
                  : 'No saved chats yet. Start a new chat to begin.'}
              </div>
            ) : (
              shown.map((chat) => (
                <article
                  className={`chatItem ${chat.id === state.currentChatId ? 'active' : ''}`}
                  key={chat.id}
                >
                  <div
                    className="chatItemMain"
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      if (renameId !== chat.id) openChat(chat.id);
                    }}
                    onKeyDown={(event) => {
                      if ((event.key === 'Enter' || event.key === ' ') && renameId !== chat.id) {
                        event.preventDefault();
                        openChat(chat.id);
                      }
                    }}
                  >
                    {renameId === chat.id ? (
                      <span className="renameForm" onClick={(event) => event.stopPropagation()}>
                        <input
                          className="renameInput"
                          value={renameTitle}
                          onChange={(event) => setRenameTitle(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              post({ type: 'renameChat', id: chat.id, title: renameTitle.trim() });
                              setRenameId(null);
                            }
                            if (event.key === 'Escape') setRenameId(null);
                          }}
                          autoFocus
                        />
                        <span className="renameActions">
                          <Button
                            size="sm"
                            variant="primary"
                            className="renameBtn"
                            onClick={() => {
                              if (renameTitle.trim())
                                post({
                                  type: 'renameChat',
                                  id: chat.id,
                                  title: renameTitle.trim(),
                                });
                              setRenameId(null);
                            }}
                          >
                            Save
                          </Button>
                          <Button size="sm" className="renameBtn" onClick={() => setRenameId(null)}>
                            Cancel
                          </Button>
                        </span>
                      </span>
                    ) : (
                      <>
                        <span className="title">{chat.title || 'Untitled chat'}</span>
                        <span className="sub">
                          {chat.id === state.currentChatId && state.busy ? (
                            <span className="chatStatusLive">
                              <i /> {state.status || 'Working…'}
                            </span>
                          ) : (
                            `${new Date(chat.updatedAt).toLocaleString()} · ${chat.messageCount || 0} messages`
                          )}
                        </span>
                      </>
                    )}
                  </div>
                  <div className="actions">
                    <IconButton
                      className="chatAction iconOnly"
                      label="Rename chat"
                      onClick={() => {
                        setRenameId(chat.id);
                        setRenameTitle(chat.title || '');
                      }}
                    >
                      <Icon name="edit" size={14} />
                    </IconButton>
                    <IconButton
                      className="chatAction iconOnly danger"
                      label="Delete chat"
                      disabled={state.busy && chat.id === state.currentChatId}
                      onClick={() => setDeleteId(chat.id)}
                    >
                      <Icon name="trash" size={14} />
                    </IconButton>
                  </div>
                </article>
              ))
            )}
          </div>
        </div>
      </div>
      {selected && (
        <ConfirmDialog
          title="Delete chat?"
          description="This chat will be permanently deleted. This action cannot be undone."
          confirmLabel="Delete chat"
          danger
          onCancel={() => setDeleteId(null)}
          onConfirm={() => {
            post({ type: 'deleteChat', id: selected.id });
            setDeleteId(null);
          }}
        />
      )}
    </section>
  );
}
