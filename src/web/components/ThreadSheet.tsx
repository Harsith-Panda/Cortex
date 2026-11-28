import { Trash2 } from "lucide-react";
import { systemClock } from "../../core/time/clock";
import { relativeTime } from "../lib/when";
import { Dialog } from "./Dialog";

export type ThreadItem = {
  threadId: string;
  title: string;
  updated: string;
  seeded: boolean;
};

export function ThreadSheet({
  currentId,
  local,
  onClose,
  onNew,
  onOpen,
  onDelete,
}: {
  currentId: string;
  local: ThreadItem[];
  onClose: () => void;
  onNew: () => void;
  onOpen: (threadId: string) => void;
  onDelete: (threadId: string) => void;
}) {
  const now = systemClock().now();
  const threads = [...local].sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated));

  return (
    <Dialog title="Chats" labelledBy="threads-title" side="left" onClose={onClose}>
      <button type="button" className="thread-new" onClick={onNew}>New chat</button>
      <p className="thread-note">Chats stay in this browser. Saved facts sync on this machine.</p>
      <ul className="thread-list">
        {threads.length === 0 ? (
          <li className="sheet-empty">No chats in this browser yet.</li>
        ) : (
          threads.map((thread) => (
            <li key={thread.threadId} className="thread-row">
              <button
                type="button"
                className={thread.threadId === currentId ? "current" : ""}
                aria-current={thread.threadId === currentId ? "true" : undefined}
                onClick={() => onOpen(thread.threadId)}
              >
                <span>{thread.title}</span>
                <span className="thread-meta">
                  {relativeTime(thread.updated, now)}
                  {thread.seeded ? <span className="demo"> DEMO</span> : null}
                </span>
              </button>
              <button
                type="button"
                className="thread-delete"
                aria-label={`Delete ${thread.title}`}
                title="Delete chat"
                onClick={(event) => {
                  event.stopPropagation();
                  if (window.confirm(`Delete “${thread.title}”? This removes the chat here and its facts from memory.`)) {
                    onDelete(thread.threadId);
                  }
                }}
              >
                <Trash2 />
              </button>
            </li>
          ))
        )}
      </ul>
    </Dialog>
  );
}
