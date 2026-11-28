import { useEffect, useState } from "react";
import { systemClock } from "../../core/time/clock";
import { relativeTime, threadTitle } from "../lib/when";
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
}: {
  currentId: string;
  local: ThreadItem[];
  onClose: () => void;
  onNew: () => void;
  onOpen: (threadId: string) => void;
}) {
  const [remote, setRemote] = useState<ThreadItem[]>([]);
  const now = systemClock().now();

  useEffect(() => {
    void fetch("/api/threads")
      .then((response) => response.json())
      .then((body: { threads?: Array<{ threadId: string; text: string; updated: string; seeded: boolean }> }) => {
        setRemote((body.threads ?? []).map((thread) => ({
          threadId: thread.threadId,
          title: threadTitle(thread.text),
          updated: thread.updated,
          seeded: thread.seeded,
        })));
      })
      .catch(() => setRemote([]));
  }, []);

  const seen = new Set<string>();
  const threads = [...local, ...remote].filter((thread) => {
    if (seen.has(thread.threadId)) return false;
    seen.add(thread.threadId);
    return true;
  });

  return (
    <Dialog title="Threads" labelledBy="threads-title" side="left" onClose={onClose}>
      <button type="button" className="thread-new" onClick={onNew}>New chat</button>
      <ul className="thread-list">
        {threads.map((thread) => (
          <li key={thread.threadId}>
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
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
