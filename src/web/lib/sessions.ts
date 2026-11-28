import type { Reply } from "./stream";
import { emptyReply, applyEvent } from "./stream";

/**
 * Browser-local chat sessions. Transcripts live here (per browser).
 * Facts / shelf-life memory stay on the server ledger and answer "what did I ask?"
 * across browsers on the same machine — they are not the thread list.
 */
export const SESSIONS_KEY = "cortex.sessions.v1";
export const ACTIVE_KEY = "cortex.activeThread";

export type StoredUserTurn = { kind: "user"; id: string; text: string; at: string; dbId?: number };
export type StoredAgentTurn = { kind: "agent"; id: string; at: string; reply: Reply; dbId?: number };
export type StoredTurn = StoredUserTurn | StoredAgentTurn;

export type StoredSession = {
  threadId: string;
  title: string;
  updated: string;
  seeded: boolean;
  turns: StoredTurn[];
};

export function loadSessions(): StoredSession[] {
  try {
    const raw = localStorage.getItem(SESSIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as StoredSession[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => item && typeof item.threadId === "string").map(reviveSession);
  } catch {
    return [];
  }
}

export function saveSessions(sessions: StoredSession[]): void {
  try {
    localStorage.setItem(SESSIONS_KEY, JSON.stringify(sessions));
  } catch {
    // Quota or private mode — chat still works; only the list is lost on refresh.
  }
}

export function listSessionMeta(sessions: StoredSession[] = loadSessions()): Array<{
  threadId: string;
  title: string;
  updated: string;
  seeded: boolean;
}> {
  return sessions
    .map(({ threadId, title, updated, seeded }) => ({ threadId, title, updated, seeded }))
    .sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated));
}

export function getSession(threadId: string, sessions: StoredSession[] = loadSessions()): StoredSession | null {
  return sessions.find((session) => session.threadId === threadId) ?? null;
}

export function upsertSession(next: StoredSession, sessions: StoredSession[] = loadSessions()): StoredSession[] {
  const others = sessions.filter((session) => session.threadId !== next.threadId);
  const updated = [next, ...others];
  saveSessions(updated);
  return updated;
}

export function removeSession(threadId: string, sessions: StoredSession[] = loadSessions()): StoredSession[] {
  const updated = sessions.filter((session) => session.threadId !== threadId);
  saveSessions(updated);
  if (readActiveThread() === threadId) writeActiveThread(null);
  return updated;
}

export function readActiveThread(): string | null {
  try {
    return localStorage.getItem(ACTIVE_KEY);
  } catch {
    return null;
  }
}

export function writeActiveThread(threadId: string | null): void {
  try {
    if (!threadId) localStorage.removeItem(ACTIVE_KEY);
    else localStorage.setItem(ACTIVE_KEY, threadId);
  } catch {
    // ignore
  }
}

/** Hydrate a server turn list into a browser session (demo import / recovery). */
export function sessionFromServerTurns(
  threadId: string,
  title: string,
  seeded: boolean,
  turns: Array<{ id: number; role: string; text: string; utcTs: string }>,
): StoredSession {
  return {
    threadId,
    title,
    updated: turns.at(-1)?.utcTs ?? new Date().toISOString(),
    seeded,
    turns: turns.map((turn) => {
      if (turn.role === "user") {
        return { kind: "user" as const, id: String(turn.id), text: turn.text, at: turn.utcTs, dbId: turn.id };
      }
      const reply = applyEvent(applyEvent(emptyReply(), { event: "token", text: turn.text }), {
        event: "done",
        text: turn.text,
        shape: "plain",
      });
      return { kind: "agent" as const, id: String(turn.id), at: turn.utcTs, reply, dbId: turn.id };
    }),
  };
}

function reviveSession(session: StoredSession): StoredSession {
  return {
    ...session,
    turns: (session.turns ?? []).map((turn) => {
      if (turn.kind === "user") return turn;
      return {
        ...turn,
        reply: { ...emptyReply(), ...turn.reply, done: true },
      };
    }),
  };
}
