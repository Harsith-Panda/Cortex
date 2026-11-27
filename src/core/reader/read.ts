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

export function readerMessages(sentences: Sentence[]): ChatMessage[] {
  const body = sentences.map((sentence) => `[${sentence.id}] ${sentence.text}`).join("\n");
  return [
    { role: "system", content: READER_SYSTEM },
    { role: "user", content: body },
  ];
}
