import { useMemo, useState } from 'react';
import { useAgent } from '../../context/AgentContext';
import { Icon } from '../shared/Icon';
import { ConfirmDialog } from '../shared/ConfirmDialog';

export function ChatListView() {
  const { state, post, setScreen } = useAgent();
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
  return (
    <section className="chatListView flex-1 overflow-auto">
      <div className="chatListInner mx-auto w-full max-w-3xl">
        <div className="chatListHead">
          <div>
            <h2>Your chats</h2>
            <p>Continue a previous task or start something new.</p>
          </div>
        </div>
        <input
          className="search"
          placeholder="Search chats…"
          autoComplete="off"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Search chats"
        />
        <div className="list flex flex-1 flex-col gap-1 overflow-auto">
          <div id="chatList">
            {shown.length === 0 ? (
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
                      if (renameId !== chat.id) {
                        setScreen('chat');
                        post({ type: 'loadChat', id: chat.id });
                      }
                    }}
                    onKeyDown={(event) => {
                      if ((event.key === 'Enter' || event.key === ' ') && renameId !== chat.id) {
                        event.preventDefault();
                        setScreen('chat');
                        post({ type: 'loadChat', id: chat.id });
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
                          <button
                            className="renameBtn primary"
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
                          </button>
                          <button className="renameBtn" onClick={() => setRenameId(null)}>
                            Cancel
                          </button>
                        </span>
                      </span>
                    ) : (
                      <>
                        <span className="title">{chat.title || 'Untitled chat'}</span>
                        <span className="sub">
                          {new Date(chat.updatedAt).toLocaleString()} · {chat.messageCount || 0}{' '}
                          messages
                        </span>
                      </>
                    )}
                  </div>
                  <div className="actions">
                    <button
                      className="chatAction iconOnly"
                      title="Rename chat"
                      aria-label="Rename chat"
                      onClick={() => {
                        setRenameId(chat.id);
                        setRenameTitle(chat.title || '');
                      }}
                    >
                      <Icon name="edit" size={14} />
                    </button>
                    <button
                      className="chatAction iconOnly danger"
                      title="Delete chat"
                      aria-label="Delete chat"
                      onClick={() => setDeleteId(chat.id)}
                    >
                      <Icon name="trash" size={14} />
                    </button>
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
