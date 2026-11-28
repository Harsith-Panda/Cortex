/**
 * Small-talk and identity replies decided in code (harness-first).
 * These must never open a web search or continue a passage-based clarify.
 */

/** Agent / relationship identity — "what are we?", "who are you?" */
export const IDENTITY = /^(?:what|who)\s+(?:are|am|is)\s+(?:we|you|i|us)\b|\b(?:who|what)\s+are\s+you\b|\bwhat\s+am\s+i\b|\btell\s+me\s+about\s+yourself\b|\bare\s+you\s+(?:an?\s+)?(?:ai|bot|chatgpt|gpt|human|real)\b|\bwhat\s+is\s+cortex\b|\bwhat\s+can\s+you\s+do\b|\bhow\s+do\s+you\s+work\b|\bare\s+we\s+(?:friends|ok|good)\b/i;

/** Bare social chat with no factual subject. */
export const SMALL_TALK =
  /^(?:hi|hello|hey|yo|thanks|thank you|thx|good (?:morning|evening|afternoon)|bye|ok(?:ay)?|cool|nice|great|awesome|sure|yep|yeah|nope|nah|lol|haha|how are you|how(?:'s| is) it going|what(?:'s| is) up|what(?:'s| is) new|nice to meet you)\b[\s!.,?]*$/i;

/**
 * Greetings with a social tail ("hello there", "hey folks") carry no subject.
 * Without this, "there" looks like an anaphoric pronoun and opens a web search.
 */
export const GREETING =
  /^(?:hi|hello|hey|yo|good (?:morning|evening|afternoon))\b(?:\s+(?:there|mate|friend|folks|everyone|everybody|team|all))?[\s!.,?]*$/i;

/** Vague pointer with no noun ("what is this?") — ask for detail, don't search junk. */
export const VAGUE_POINT = /^(?:what|who)\s+(?:is|are|was|were)\s+(?:this|that|it|these|those)\s*\??$/i;

/**
 * Incomplete / accidental fragments ("what is", "who is the").
 * Searching these invents dictionary junk — ask for the rest instead.
 * Bare "why?" / "how?" alone are follow-ups, not incomplete asks.
 */
export function isIncompleteAsk(text: string): boolean {
  const trimmed = text.trim().replace(/[?!.]+$/g, "").trim();
  if (trimmed.length < 2) return true;
  // Single interrogatives are clarifiers ("why?", "how?") — leave to follow-up routing.
  if (/^(?:what|who|where|when|why|how)$/i.test(trimmed)) return false;
  // "what is", "who are", "how does" with nothing after the helper verb/article
  if (/^(?:what|who|where|when|why|how)\s+(?:is|are|was|were|do|does|did|can|could|would|should|the|a|an)\s*$/i.test(trimmed)) {
    return true;
  }
  // Dangling article/preposition: "what is the", "tell me about"
  if (/\b(?:the|a|an|of|for|to|about|and|or)\s*$/i.test(trimmed) && trimmed.split(/\s+/).length <= 5) {
    return true;
  }
  return false;
}

export function isIdentityOrChat(text: string): boolean {
  const trimmed = text.trim();
  return IDENTITY.test(trimmed) || SMALL_TALK.test(trimmed) || GREETING.test(trimmed) || VAGUE_POINT.test(trimmed) || isIncompleteAsk(trimmed);
}

/**
 * Deterministic reply when the speaker LLM is down or we want a stable voice.
 * Mirrors a normal chatbot: say who is talking, invite a clearer ask.
 */
export function chatReply(message: string, intent: "chat" | "meta"): string {
  const trimmed = message.trim();
  if (IDENTITY.test(trimmed) || intent === "meta") {
    if (/what are we|who are we|are we\b/i.test(trimmed)) {
      return [
        "I'm Cortex, an AI assistant with web search — and you're a person chatting with me.",
        "In this conversation you ask questions and I try to answer them: live search for facts, the ledger when you ask what we talked about earlier.",
        "If you meant something more specific (a topic we were discussing, or a philosophical angle), say a bit more and I'll help.",
      ].join("\n\n");
    }
    if (/what can you do|how do you work|what is cortex/i.test(trimmed)) {
      return "I'm Cortex. I search the web for factual questions, keep answers as claims with a shelf life, and recall what you asked earlier when you ask me to. I only say a fact is unchanged after checking its page on this turn.";
    }
    return "I'm Cortex, an AI assistant. You're chatting with me here — ask a factual question and I'll search, or ask what you asked earlier and I'll look it up in memory.";
  }
  if (isIncompleteAsk(trimmed)) {
    return "Looks like that got cut off — what did you want to know about? Name a topic and I'll search, or ask what you asked earlier and I'll check memory.";
  }
  if (VAGUE_POINT.test(trimmed)) {
    return "Not sure what you're pointing at. Name a product, place, or person and I'll look it up.";
  }
  if (/^(?:hi|hello|hey|yo)\b/i.test(trimmed)) {
    return "Hi! Ask me something factual and I'll search; ask what you asked earlier and I'll check memory.";
  }
  if (/thanks|thank you|thx/i.test(trimmed)) return "You're welcome.";
  if (/bye\b/i.test(trimmed)) return "Bye — ask anytime.";
  if (/how are you|how(?:'s| is) it going|what(?:'s| is) up/i.test(trimmed)) {
    return "Doing fine. What do you want to look up or recall?";
  }
  const math = trimmed.match(/^\s*(\d+)\s*([+\-*/])\s*(\d+)\s*$/);
  if (math) {
    // Math is handled by the caller with a card; this is only a last-resort line.
    return "That's a calculation — I can do that without searching.";
  }
  return "I can answer that without searching the web. Ask a factual question if you want sources.";
}
