/**
 * Citation extraction and verification (REQ-AGT-03).
 *
 * Generation is not trusted to cite honestly. Every `[[slug]]` in the answer is
 * checked against gbrain, and unresolvable ones are marked `verified: false`.
 *
 * The guard ANNOTATES; it never rewrites the answer. Silently deleting a bad
 * citation would hide exactly the failure this exists to detect — the user
 * would see a confident answer with one fewer source and no signal anything
 * was wrong.
 */

import { callTool } from './mcp';

export interface Citation {
  slug: string;
  verified: boolean;
  title?: string;
  permalink?: string;
  kind: 'gmail' | 'drive' | 'person' | 'application' | 'other';
}

const CITATION_PATTERN = /\[\[([^\]|]+?)\]\]/g;

export function extractCitations(text: string): string[] {
  const slugs = new Set<string>();
  for (const match of text.matchAll(CITATION_PATTERN)) {
    const slug = match[1].trim();
    if (slug) slugs.add(slug);
  }
  return [...slugs];
}

function kindOf(slug: string): Citation['kind'] {
  if (slug.startsWith('sources/gmail/')) return 'gmail';
  if (slug.startsWith('sources/drive/')) return 'drive';
  if (slug.startsWith('people/')) return 'person';
  if (slug.startsWith('applications/')) return 'application';
  return 'other';
}

/** Pull `title:` and the outbound permalink out of a fetched page. */
function parsePageMeta(pageText: string): { title?: string; permalink?: string } {
  const title = pageText.match(/^title:\s*'?(.+?)'?\s*$/m)?.[1];
  const permalink =
    pageText.match(/^permalink:\s*'?(https?:\/\/[^'\s]+)'?\s*$/m)?.[1] ??
    pageText.match(/^web_view_link:\s*'?(https?:\/\/[^'\s]+)'?\s*$/m)?.[1];
  return { title, permalink };
}

/**
 * Verify each cited slug by fetching it.
 *
 * `get_page` is used rather than `resolve_slugs` because we want the title and
 * permalink anyway for the UI chips, so one call does both jobs.
 */
export async function verifyCitations(slugs: readonly string[]): Promise<Citation[]> {
  const results = await Promise.all(
    slugs.map(async (slug): Promise<Citation> => {
      const { text, isError } = await callTool('get_page', { slug });

      // A missing page comes back either as an MCP error or as a body that
      // says so; treat both as unverified rather than trusting the happy path.
      const missing =
        isError ||
        /not found|no such page|does not exist/i.test(text.slice(0, 200)) ||
        text.trim() === '(empty result)';

      if (missing) return { slug, verified: false, kind: kindOf(slug) };

      const { title, permalink } = parsePageMeta(text);
      return { slug, verified: true, title, permalink, kind: kindOf(slug) };
    }),
  );

  return results;
}

/** Which connectors an answer's verified citations actually span (REQ-AGT-05). */
export function sourcesFromCitations(citations: readonly Citation[]): string[] {
  const sources = new Set<string>();
  for (const c of citations) {
    if (!c.verified) continue;
    if (c.kind === 'gmail') sources.add('gmail');
    if (c.kind === 'drive') sources.add('drive');
  }
  return [...sources].sort();
}
