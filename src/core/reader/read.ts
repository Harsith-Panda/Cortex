import type { ChatMessage } from "../../llm/types";
import { READER_SYSTEM } from "./schema";
import { evidenceSentences, htmlToText, type Sentence } from "./text";
import { verifyClaims, type VerifyResult } from "./verify";

export type ReadResult = VerifyResult & {
  sentences: Sentence[];
};

export async function readEvidence(args: {
  pageText: string;
  complete: (messages: ChatMessage[]) => Promise<{ ok: true; text: string } | { ok: false }>;
}): Promise<ReadResult> {
  const pageText = htmlToText(args.pageText);
  const sentences = evidenceSentences(pageText);
  if (sentences.length === 0) return { claims: [], dropped: 0, sentences };
  const result = await args.complete(readerMessages(sentences));
  if (!result.ok) return { claims: [], dropped: 0, sentences };
  const verified = verifyClaims(result.text, pageText, sentences);
  return { ...verified, sentences };
}

export type BatchPiece = { key: string; text: string };

export type BatchClaim = VerifyResult["claims"][number] & { sourceKey: string };

/** One reader call for every snippet and region on the turn. Sentence ids are global. */
export async function readBatch(args: {
  pieces: BatchPiece[];
  complete: (messages: ChatMessage[]) => Promise<{ ok: true; text: string } | { ok: false }>;
}): Promise<{ claims: BatchClaim[]; dropped: number; failed: boolean }> {
  const built = buildBatch(args.pieces);
  if (built.sentences.length === 0) return { claims: [], dropped: 0, failed: false };
  const result = await args.complete(readerMessages(built.sentences));
  if (!result.ok) return { claims: [], dropped: 0, failed: true };
  const verified = verifyClaims(result.text, built.text, built.sentences);
  const claims: BatchClaim[] = [];
  let dropped = verified.dropped;
  for (const claim of verified.claims) {
    const keys = new Set(claim.quoteIds.map((id) => built.owner.get(id)));
    const sourceKey = [...keys][0];
    if (keys.size !== 1 || !sourceKey) {
      dropped += 1;
      continue;
    }
    claims.push({ ...claim, sourceKey });
  }
  return { claims, dropped, failed: false };
}

function buildBatch(pieces: BatchPiece[]): { text: string; sentences: Sentence[]; owner: Map<string, string> } {
  const sentences: Sentence[] = [];
  const owner = new Map<string, string>();
  let text = "";
  let number = 0;
  for (const piece of pieces.slice(0, 4)) {
    const local = evidenceSentences(htmlToText(piece.text), 350);
    for (const sentence of local) {
      number += 1;
      if (text.length > 0) text += "\n";
      const start = text.length;
      text += sentence.text;
      const id = `s${number}`;
      sentences.push({ id, text: sentence.text, start, end: text.length });
      owner.set(id, piece.key);
    }
  }
  return { text, sentences, owner };
}

export function readerMessages(sentences: Sentence[]): ChatMessage[] {
  const body = sentences.map((sentence) => `[${sentence.id}] ${sentence.text}`).join("\n");
  return [
    { role: "system", content: READER_SYSTEM },
    { role: "user", content: body },
  ];
}
