/**
 * Pure normalization helpers. No I/O, no API calls, no LLM — every function
 * here is deterministic and unit-testable, which matters because these are the
 * functions the join rules depend on (02-data-model.md §Attachment matching).
 */

import { config } from './config';

/** Lowercase, strip display name and angle brackets: `"A B" <a@b.com>` -> `a@b.com`. */
export function normalizeEmail(raw: string): string {
  const angled = raw.match(/<([^>]+)>/);
  const addr = (angled ? angled[1] : raw).trim().toLowerCase();
  return addr.replace(/^mailto:/, '');
}

/** Best-effort display name from a header value; falls back to the local part. */
export function displayNameFrom(raw: string): string {
  const named = raw.match(/^\s*"?([^"<]+?)"?\s*</);
  if (named && named[1].trim()) return named[1].trim();
  const addr = normalizeEmail(raw);
  const local = addr.split('@')[0] ?? addr;
  return local
    .split(/[._-]+/)
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');
}

export function domainOf(email: string): string | null {
  const at = normalizeEmail(email).split('@');
  return at.length === 2 && at[1] ? at[1] : null;
}

/** Employer domain, or null for a public provider (which implies nothing). */
export function companyDomainOf(email: string): string | null {
  const domain = domainOf(email);
  if (!domain) return null;
  if ((config.publicEmailDomains as readonly string[]).includes(domain)) return null;
  return domain;
}

export function isNoiseSender(email: string): boolean {
  const addr = normalizeEmail(email);
  return (config.noiseSenders as readonly string[]).some((pattern) => addr.includes(pattern));
}

/**
 * Filename normalization for attachment matching. Lowercase, drop a leading
 * "copy of", drop a trailing " (2)", collapse separators to single hyphens,
 * preserve the extension.
 *
 * `Copy of Contract_Draft v3 (1).PDF` -> `contract-draft-v3.pdf`
 */
export function normalizeFilename(raw: string): string {
  const trimmed = raw.trim();
  const dot = trimmed.lastIndexOf('.');
  const hasExt = dot > 0 && dot < trimmed.length - 1;
  let stem = hasExt ? trimmed.slice(0, dot) : trimmed;
  const ext = hasExt ? trimmed.slice(dot + 1).toLowerCase() : '';

  stem = stem.toLowerCase();
  stem = stem.replace(/^copy\s+of\s+/, '');
  stem = stem.replace(/\s*\(\d+\)\s*$/, '');
  stem = stem.replace(/[\s_]+/g, '-');
  stem = stem.replace(/-+/g, '-').replace(/^-|-$/g, '');

  return ext ? `${stem}.${ext}` : stem;
}

/** Filesystem- and gbrain-safe slug component. */
export function slugify(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
}

/**
 * Markers that begin a quoted reply chain. Everything from the first match to
 * the end of the body is dropped.
 */
const QUOTE_MARKERS: RegExp[] = [
  /^On .{5,120}\bwrote:\s*$/im, //           Gmail / Apple Mail
  /^-{2,}\s*Original Message\s*-{2,}/im, //  Outlook
  /^_{5,}\s*$/m, //                          Outlook horizontal rule
  /^From:\s.+\nSent:\s/im, //                Outlook header block
  /^\s*>{1,}\s?.*$/m, //                     plain-text quoting
  /^Sent from my \w+/im, //                  mobile signature
];

/** Signature separator per RFC 3676 — `-- ` on a line of its own. */
const SIGNATURE_SEPARATOR = /^--\s*$/m;

/**
 * Strip quoted reply chains and signatures (REQ-ING-09).
 *
 * Unstripped quoting means the same paragraph is embedded once per reply in
 * the chain, which inflates its term frequency and lets a trivial thread
 * outrank the substantive one. Cutting at the earliest marker is deliberately
 * aggressive: losing a little trailing prose is cheaper than poisoning the
 * ranking, and the full text is always one permalink away.
 */
export function stripQuotedReply(body: string): string {
  let cut = body.length;

  for (const marker of QUOTE_MARKERS) {
    const match = marker.exec(body);
    if (match && match.index < cut) cut = match.index;
  }

  const sig = SIGNATURE_SEPARATOR.exec(body);
  if (sig && sig.index < cut) cut = sig.index;

  return collapseBlankLines(body.slice(0, cut).trim());
}

function collapseBlankLines(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Cap an excerpt at a word boundary. */
export function excerpt(text: string, maxChars = 600): string {
  const clean = collapseBlankLines(text);
  if (clean.length <= maxChars) return clean;
  const slice = clean.slice(0, maxChars);
  const lastSpace = slice.lastIndexOf(' ');
  return `${(lastSpace > maxChars * 0.6 ? slice.slice(0, lastSpace) : slice).trimEnd()}…`;
}

/** Escape a string for safe single-quoted YAML. */
export function yamlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** Render a string array as a YAML flow sequence. */
export function yamlList(values: readonly string[]): string {
  if (values.length === 0) return '[]';
  return `[${values.map(yamlString).join(', ')}]`;
}

/** Stable dedupe preserving first-seen order. */
export function uniq<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}
