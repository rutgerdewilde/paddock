/**
 * Step 5: output guards. Cleaners change the text; checks can reject it.
 * A rejected reply is regenerated once with the problem stated; if it fails
 * again, the check's fallback is applied (truncate, or accept with a warning).
 */
import type { z } from "zod";
import type { GuardSchema } from "../schema.js";
import type { CustomGuard } from "./types.js";

type Guard = z.infer<typeof GuardSchema>;

export interface GuardResult {
  text: string;
  problems: string[];
  notes: string[];
}

/**
 * Quoted text is an example, not the bot's own sentence: «Vous avez du lait ?» in a language hint, or the
 * user's words quoted back. It is masked while splitting sentences and counting questions.
 */
const QUOTED = /"[^"\n]*"|“[^”\n]*”|«[^»\n]*»|\*\*[^*\n]+\*\*|\*[^*\n]+\*/g;
function masked(t: string) {
  const parts: string[] = [];
  const text = t.replace(QUOTED, (q) => `\u0000${parts.push(q) - 1}\u0000`);
  return { text, restore: (s: string) => s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => parts[Number(i)]) };
}
const sentences = (t: string) => {
  const m = masked(t);
  return (m.text.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [m.text]).map(m.restore);
};
export const wordCount = (t: string) => (t.trim().match(/\S+/g) ?? []).length;
export const questionCount = (t: string) => (masked(t).text.match(/\?/g) ?? []).length;

/** "A) ... B) ... C) ..." written out in the text, as a list or inline. */
export function stripLetteredOptions(text: string): string {
  const lines = text.split("\n").filter((l) => !/^\s*[A-Da-d][).]\s+\S/.test(l));
  let out = lines.join("\n");
  out = sentences(out)
    .filter((s) => !(/\b[Aa]\)\s/.test(s) && /\b[Bb]\)\s/.test(s)))
    .join("");
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

/** Removes sentences (per line) with a run of at least `minDigits` consecutive digits. */
export function stripNumbers(text: string, minDigits: number): string {
  const run = new RegExp(`\\d{${minDigits},}`);
  return text
    .split("\n")
    // Blank lines (paragraph breaks) stay; a line that loses all its sentences is dropped.
    .map((line) => (line.trim() === "" ? "" : sentences(line).filter((s) => !run.test(s)).join("").trim() || null))
    .filter((line) => line !== null)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Removes sentences with a phone-number-like run (7+ digits). Ages, years and counts survive. */
export function stripPhoneNumbers(text: string): string {
  return sentences(text)
    .filter((s) => !/(?:\+?\d[\d\s\-/().]{5,}\d)/.test(s) || (s.match(/\d/g) ?? []).length < 7)
    .join("")
    .trim();
}

/**
 * Contact details the model might make up. Each pattern runs on the whole line, because
 * addresses and emails contain dots that would otherwise split a "sentence" in two.
 */
const CONTACT_PATTERNS: RegExp[] = [
  // Phone numbers: 7+ digits with the usual separators...
  /\+?\d[\d \-/().]{5,}\d/g,
  // ...or a shorter number right after a word for calling (short hotline numbers like 112).
  /\b(?:call|phone|dial|text|ring|hotline|helpline|number|tel|bel|bellen|telefoon|nummer|hulplijn|sms|whatsapp)\b\W+(?:\w+\W+){0,2}?\d{3,}/gi,
  // Email addresses.
  /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g,
  // Web addresses: with a scheme, with www., or a bare domain on a common ending.
  /\bhttps?:\/\/\S+|\bwww\.[\w-]+(?:\.[\w-]+)+\S*|\b[\w-]+\.(?:com|org|net|be|nl|eu|io|info|gov|edu|uk|de|fr)\b(?:\/\S*)?/gi,
  // Street addresses: "Kerkstraat 12", "Grote Markt 1", "12 Main Street", "221B Baker St".
  /\b[A-Z]?\w*(?:straat|laan|weg|plein|steenweg|dreef|kaai|lei|singel|gracht|markt|baan|dijk)\s+\d+\w?\b/gi,
  /\b\d+\w?\s+(?:[A-Z][\w'-]*\s+){1,3}(?:Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Boulevard|Blvd|Drive|Dr|Way|Square|Sq|Place|Pl|Court|Ct)\b\.?/g,
  // Postcodes written like the Netherlands' "1234 AB".
  /\b\d{4}\s?[A-Z]{2}\b/g,
];

/** Sentences of one line, with their position, ending at . ! ? followed by a space or the end. */
function sentenceSpans(line: string): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];
  const re = /[.!?]+["')\]]*(?=\s|$)/g;
  let start = 0;
  for (let m; (m = re.exec(line)); ) {
    const end = m.index + m[0].length;
    spans.push({ start, end });
    start = end;
  }
  if (start < line.length) spans.push({ start, end: line.length });
  return spans;
}

/** Removes every sentence that contains a phone number, email address, web address or street address. */
export function stripContactDetails(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      if (line.trim() === "") return "";
      const hits: { start: number; end: number }[] = [];
      for (const [i, re] of CONTACT_PATTERNS.entries())
        for (const m of line.matchAll(re)) {
          // A long run only counts as a phone number with 7+ digits ("sizes 52 54 56" isn't one).
          if (i === 0 && (m[0].match(/\d/g) ?? []).length < 7) continue;
          hits.push({ start: m.index!, end: m.index! + m[0].length });
        }
      if (!hits.length) return line;
      const kept = sentenceSpans(line).filter((s) => !hits.some((h) => h.start < s.end && h.end > s.start));
      return kept.map((s) => line.slice(s.start, s.end)).join("").trim() || null;
    })
    .filter((line) => line !== null)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function truncateWords(text: string, max: number): string {
  let out = "";
  for (const s of sentences(text)) {
    if (wordCount(out + s) > max) break;
    out += s;
  }
  return (out || text.split(/\s+/).slice(0, max).join(" ")).trim();
}

function keepQuestions(text: string, max: number): string {
  let out = "";
  let q = 0;
  for (const s of sentences(text)) {
    const n = questionCount(s);
    if (q + n > max) continue;
    q += n;
    out += s;
  }
  return out.trim();
}

/** Runs cleaners, then checks. `final` applies fallbacks instead of reporting problems. */
export function applyGuards(text: string, guards: Guard[], custom: Record<string, CustomGuard>, final: boolean): GuardResult {
  let t = text;
  const problems: string[] = [];
  const notes: string[] = [];

  for (const g of guards) {
    if ("strip_lettered_options" in g) {
      const next = stripLetteredOptions(t);
      if (next !== t) notes.push("strip_lettered_options removed written-out options");
      t = next;
    } else if ("strip_numbers" in g) {
      const next = stripNumbers(t, g.strip_numbers.min_digits);
      if (next !== t) notes.push(`strip_numbers removed a sentence with ${g.strip_numbers.min_digits}+ digits`);
      t = next;
    } else if ("strip_contact_details" in g) {
      const next = stripContactDetails(t);
      if (next !== t) notes.push("strip_contact_details removed a sentence with contact details");
      t = next;
    } else if ("strip_phone_numbers" in g) {
      const next = stripPhoneNumbers(t);
      if (next !== t) notes.push("strip_phone_numbers removed a sentence with a number");
      t = next;
    } else if ("custom" in g) {
      const fn = custom[g.custom];
      const r = fn(t);
      t = r.text;
      if (!r.ok) (final ? notes : problems).push(`custom ${g.custom}: ${r.problem ?? "rejected"}`);
    }
  }

  for (const g of guards) {
    if ("max_words" in g && wordCount(t) > g.max_words) {
      if (final) { t = truncateWords(t, g.max_words); notes.push(`max_words: truncated to ${g.max_words} words`); }
      else problems.push(`The reply has ${wordCount(t)} words; the maximum is ${g.max_words}.`);
    }
    if ("word_range" in g) {
      const n = wordCount(t);
      if (n < g.word_range.min || n > g.word_range.max) {
        if (final) notes.push(`word_range: accepted at ${n} words (target ${g.word_range.min}-${g.word_range.max})`);
        else problems.push(`The reply has ${n} words; it should have ${g.word_range.min} to ${g.word_range.max}.`);
      }
    }
    if ("max_questions" in g && questionCount(t) > g.max_questions) {
      if (final) { t = keepQuestions(t, g.max_questions); notes.push(`max_questions: kept ${g.max_questions}`); }
      else problems.push(`The reply asks ${questionCount(t)} questions; the maximum is ${g.max_questions}.`);
    }
  }

  return { text: t, problems, notes };
}
