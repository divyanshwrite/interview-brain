'use client';

import { useState } from 'react';
import type { ToolCall } from './types';

/**
 * The tool-activity strip (REQ-UI-03).
 *
 * This is what turns "it reasons across sources" from a claim into something a
 * reviewer can watch happen. The cross-source badge is the headline: an answer
 * that only ever touched one connector has not done the interesting thing.
 */

const LABEL: Record<string, string> = {
  search: 'searched',
  get_page: 'read',
  get_links: 'followed links from',
  get_backlinks: 'found what links to',
  traverse_graph: 'traversed graph from',
  list_pages: 'listed',
  get_timeline: 'read timeline of',
  resolve_slugs: 'resolved',
};

function describe(call: ToolCall): string {
  const verb = LABEL[call.name] ?? call.name;
  const a = call.args;
  const target =
    (typeof a.query === 'string' && `“${a.query}”`) ||
    (typeof a.slug === 'string' && a.slug) ||
    (typeof a.type === 'string' && `all ${a.type} pages`) ||
    (Array.isArray(a.slugs) && `${a.slugs.length} slug(s)`) ||
    '';
  return `${verb} ${target}`.trim();
}

export function ToolTrace({
  calls,
  sourcesTouched,
}: {
  calls: ToolCall[];
  sourcesTouched?: string[];
}) {
  const [open, setOpen] = useState(false);
  if (calls.length === 0) return null;

  const crossSource = (sourcesTouched?.length ?? 0) > 1;

  return (
    <div className="mt-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="rounded-full border border-stone-300 px-2.5 py-1 font-medium text-stone-600 transition hover:bg-stone-100 dark:border-stone-700 dark:text-stone-400 dark:hover:bg-stone-800"
        >
          {open ? '▾' : '▸'} {calls.length} brain {calls.length === 1 ? 'lookup' : 'lookups'}
        </button>

        {crossSource && (
          <span
            className="rounded-full bg-emerald-100 px-2.5 py-1 font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
            title="This answer combined pages from more than one connected tool"
          >
            cross-source: {sourcesTouched?.join(' + ')}
          </span>
        )}
        {!crossSource && sourcesTouched?.length === 1 && (
          <span className="rounded-full bg-stone-100 px-2.5 py-1 text-stone-600 dark:bg-stone-800 dark:text-stone-400">
            {sourcesTouched[0]} only
          </span>
        )}
      </div>

      {open && (
        <ol className="mt-2 space-y-1 border-l-2 border-stone-200 pl-3 dark:border-stone-800">
          {calls.map((call, i) => (
            <li
              key={`${call.name}-${i}`}
              className={`font-mono ${call.isError ? 'text-red-600 dark:text-red-400' : 'text-stone-500 dark:text-stone-400'}`}
            >
              <span className="text-stone-400 dark:text-stone-600">{i + 1}.</span> {describe(call)}
              <span className="ml-1 text-stone-400 dark:text-stone-600">({call.ms}ms)</span>
              {call.isError && ' — failed'}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
