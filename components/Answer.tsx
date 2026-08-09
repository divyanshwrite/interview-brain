'use client';

import type { Citation } from './types';

/**
 * Renders answer text with `[[slug]]` markers turned into citation chips
 * (REQ-UI-04).
 *
 * A citation that failed verification renders in red and says so. It is not
 * hidden: an unverifiable citation is a signal the user needs, and quietly
 * dropping it would leave a confident-looking answer with no trace of the
 * problem (03-agent-contract.md §Citation guard).
 */

const KIND_STYLE: Record<Citation['kind'], string> = {
  gmail: 'bg-blue-100 text-blue-800 hover:bg-blue-200 dark:bg-blue-950 dark:text-blue-300',
  drive: 'bg-amber-100 text-amber-900 hover:bg-amber-200 dark:bg-amber-950 dark:text-amber-300',
  person: 'bg-violet-100 text-violet-800 hover:bg-violet-200 dark:bg-violet-950 dark:text-violet-300',
  application:
    'bg-teal-100 text-teal-800 hover:bg-teal-200 dark:bg-teal-950 dark:text-teal-300',
  other: 'bg-stone-100 text-stone-700 hover:bg-stone-200 dark:bg-stone-800 dark:text-stone-300',
};

const KIND_ICON: Record<Citation['kind'], string> = {
  gmail: '✉',
  drive: '📄',
  person: '👤',
  application: '💼',
  other: '•',
};

function Chip({ slug, citation }: { slug: string; citation?: Citation }) {
  if (citation && !citation.verified) {
    return (
      <span
        className="mx-0.5 inline-flex items-center gap-1 rounded bg-red-100 px-1.5 py-0.5 align-baseline text-xs font-medium text-red-800 dark:bg-red-950 dark:text-red-300"
        title={`This citation could not be verified — no page with the slug "${slug}" exists in the brain.`}
      >
        ⚠ unverified: {slug}
      </span>
    );
  }

  const kind = citation?.kind ?? 'other';
  const label = citation?.title ?? slug.split('/').pop() ?? slug;
  const className = `mx-0.5 inline-flex items-center gap-1 rounded px-1.5 py-0.5 align-baseline text-xs font-medium transition ${KIND_STYLE[kind]}`;
  const title = citation?.permalink
    ? `${slug}\nOpens the original in ${kind === 'gmail' ? 'Gmail' : 'Drive'}`
    : slug;

  if (citation?.permalink) {
    return (
      <a href={citation.permalink} target="_blank" rel="noreferrer" className={className} title={title}>
        {KIND_ICON[kind]} {label}
      </a>
    );
  }
  return (
    <span className={className} title={title}>
      {KIND_ICON[kind]} {label}
    </span>
  );
}

/** Split on `[[slug]]` and interleave chips with text. */
export function Answer({ text, citations }: { text: string; citations?: Citation[] }) {
  const bySlug = new Map((citations ?? []).map((c) => [c.slug, c]));
  const parts = text.split(/(\[\[[^\]]+\]\])/g);

  return (
    <div className="whitespace-pre-wrap leading-relaxed">
      {parts.map((part, i) => {
        const match = part.match(/^\[\[([^\]]+)\]\]$/);
        if (!match) return <span key={i}>{part}</span>;
        const slug = match[1].trim();
        return <Chip key={i} slug={slug} citation={bySlug.get(slug)} />;
      })}
    </div>
  );
}
