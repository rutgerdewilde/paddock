/**
 * Keyword matching: the one rule shared by the engine, the checker, the linter and the studio.
 * No Node imports, so it runs in the browser too.
 */
export interface KeywordSetLike {
  phrases: string[];
  match?: "contains" | "whole_message" | "starts_with";
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const normalise = (s: string) =>
  s.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, " ").trim();

/** Phrases of the set that match the message (empty: no match). */
export function matchingPhrases(set: KeywordSetLike, message: string): string[] {
  const msg = normalise(message);
  const match = set.match ?? "contains";
  return set.phrases.filter((p) => {
    const phrase = normalise(p);
    if (!phrase) return false;
    if (match === "whole_message") return phrase === msg.replace(/[.!?,;:]+$/g, "").trim();
    if (match === "starts_with") return new RegExp(`^${escape(phrase)}($|[^\\p{L}\\p{N}])`, "u").test(msg);
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escape(phrase)}($|[^\\p{L}\\p{N}])`, "u").test(msg);
  });
}

export const matchesKeywordSet = (set: KeywordSetLike, message: string) => matchingPhrases(set, message).length > 0;
