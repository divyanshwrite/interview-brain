/**
 * The agent's tool surface: eight gbrain READ operations.
 *
 * Descriptions are prescriptive about WHEN to call, not just what the tool
 * does. That is deliberate — trigger conditions in a tool description measurably
 * raise should-call rate, and this model reaches for tools conservatively by
 * default. The `get_links` description in particular has to actively push the
 * model toward the graph, because its instinct is to search again (REQ-AGT-06).
 *
 * Deliberately absent: every mutating operation, and gbrain's own `think`.
 * See 03-agent-contract.md §Why we do our own reasoning.
 */

import { betaTool } from '@anthropic-ai/sdk/helpers/beta/json-schema';
import { callTool } from './mcp';

/** One observed tool invocation, surfaced to the UI (REQ-UI-03). */
export interface ToolCallRecord {
  name: string;
  args: Record<string, unknown>;
  ms: number;
  resultSummary: string;
  isError: boolean;
}

/**
 * Collects the trace for one turn. An instance is created per request rather
 * than shared at module scope, so concurrent requests cannot interleave traces.
 */
export class ToolTracer {
  readonly calls: ToolCallRecord[] = [];

  /** Slug prefixes seen in results — drives the cross-source badge. */
  get sourcesTouched(): string[] {
    const sources = new Set<string>();
    for (const call of this.calls) {
      if (call.resultSummary.includes('sources/gmail')) sources.add('gmail');
      if (call.resultSummary.includes('sources/drive')) sources.add('drive');
    }
    return [...sources].sort();
  }

  /** Every slug mentioned in any tool result this turn. */
  get slugsSeen(): string[] {
    const slugs = new Set<string>();
    for (const call of this.calls) {
      for (const m of call.resultSummary.matchAll(/\b((?:sources|people|companies|applications)\/[\w./-]+)/g)) {
        slugs.add(m[1]);
      }
    }
    return [...slugs];
  }

  record(rec: ToolCallRecord): void {
    this.calls.push(rec);
  }
}

/** Wrap a gbrain op so every call is timed and traced. */
function traced(tracer: ToolTracer, name: string) {
  return async (args: Record<string, unknown>): Promise<string> => {
    const started = Date.now();
    const { text, isError } = await callTool(name, args);
    tracer.record({
      name,
      args,
      ms: Date.now() - started,
      // Keep the full text: the tracer doubles as the citation-verification
      // corpus, and truncating here would hide slugs the model went on to cite.
      resultSummary: text,
      isError,
    });
    return text;
  };
}

/**
 * Build the tool set for one request.
 *
 * `today` is injected so relative dates resolve, and lives in the tool
 * descriptions rather than the cached system prefix — a date in the prefix
 * would invalidate the prompt cache on every request.
 */
export function buildTools(tracer: ToolTracer) {
  const search = traced(tracer, 'search');
  const getPage = traced(tracer, 'get_page');
  const listPages = traced(tracer, 'list_pages');
  const getLinks = traced(tracer, 'get_links');
  const getBacklinks = traced(tracer, 'get_backlinks');
  const traverseGraph = traced(tracer, 'traverse_graph');
  const getTimeline = traced(tracer, 'get_timeline');
  const resolveSlugs = traced(tracer, 'resolve_slugs');

  return [
    betaTool({
      name: 'search',
      description:
        'Full-text and semantic search across the whole brain — email threads, Drive files, ' +
        'people and job applications. Call this FIRST for almost any question that names a ' +
        'topic, company, subject line, filename or person. Returns matching pages with their ' +
        'slugs and an excerpt. Slugs are prefixed by source: sources/gmail/… is an email ' +
        'thread, sources/drive/… is a Drive file, people/… and applications/… are derived pages.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search terms. Natural language works.' },
          limit: { type: 'number', description: 'Max results (default 10).' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      run: async ({ query, limit }) => search({ query, limit: limit ?? 10 }),
    }),

    betaTool({
      name: 'get_page',
      description:
        'Read one page in full by slug. Call this after a search result looks relevant and you ' +
        'need the actual content — the email body, the file metadata, the application status. ' +
        'Search excerpts are truncated; this is not.',
      inputSchema: {
        type: 'object',
        properties: {
          slug: { type: 'string', description: 'Exact page slug, e.g. sources/gmail/thr-abc123.' },
        },
        required: ['slug'],
        additionalProperties: false,
      },
      run: async ({ slug }) => getPage({ slug }),
    }),

    betaTool({
      name: 'get_links',
      description:
        'List the pages this page links OUT to, with the type of each link. This is the ' +
        'single most important tool for questions that span email and Drive. Call it whenever ' +
        'you have an email thread or an application and need to know what it connects to — ' +
        'do NOT search again for something a link already points at. ' +
        'Link types: attached_file (an email thread -> the Drive file that was attached), ' +
        'participant (thread -> person), shared_with (Drive file -> person), ' +
        'evidence (application -> the email thread proving its status), ' +
        'submission (application -> the Drive file that was submitted). ' +
        'These links were computed deterministically at ingest by comparing filenames, byte ' +
        'sizes and checksums, so they are more reliable than inferring a connection yourself.',
      inputSchema: {
        type: 'object',
        properties: {
          slug: { type: 'string', description: 'Page whose outgoing links you want.' },
        },
        required: ['slug'],
        additionalProperties: false,
      },
      run: async ({ slug }) => getLinks({ slug }),
    }),

    betaTool({
      name: 'get_backlinks',
      description:
        'List the pages that link IN to this page. Use it to run a link backwards: given a ' +
        'Drive file, which email threads attached it? Given a person, which threads and files ' +
        'involve them? This is how you answer "which of my files have I actually emailed to ' +
        'someone" — a file with no incoming thread link was never sent.',
      inputSchema: {
        type: 'object',
        properties: {
          slug: { type: 'string', description: 'Page whose incoming links you want.' },
        },
        required: ['slug'],
        additionalProperties: false,
      },
      run: async ({ slug }) => getBacklinks({ slug }),
    }),

    betaTool({
      name: 'traverse_graph',
      description:
        'Follow links several hops from a starting page and return everything reachable. Use ' +
        'this for multi-hop questions where one get_links call is not enough — for example ' +
        'application -> the thread that evidences it -> the file attached to that thread. ' +
        'Prefer get_links when a single hop will do; this returns more and is noisier.',
      inputSchema: {
        type: 'object',
        properties: {
          slug: { type: 'string', description: 'Starting page.' },
          depth: { type: 'number', description: 'Hops to follow (default 2, keep it small).' },
        },
        required: ['slug'],
        additionalProperties: false,
      },
      run: async ({ slug, depth }) => traverseGraph({ slug, depth: depth ?? 2 }),
    }),

    betaTool({
      name: 'list_pages',
      description:
        'Enumerate pages by type, optionally filtered by slug prefix. Use it when the question ' +
        'is about a whole category rather than a topic — "what jobs have I applied to" starts ' +
        'with type=application, "what files do I have" with type=drive_file. ' +
        'Types: email_thread, drive_file, person, application.',
      inputSchema: {
        type: 'object',
        properties: {
          type: { type: 'string', description: 'One of: email_thread, drive_file, person, application.' },
          slug_prefix: { type: 'string', description: 'e.g. sources/drive/ to restrict to Drive.' },
          limit: { type: 'number', description: 'Max results (default 50).' },
        },
        required: [],
        additionalProperties: false,
      },
      run: async ({ type, slug_prefix, limit }) =>
        listPages({
          ...(type ? { type } : {}),
          ...(slug_prefix ? { slug_prefix } : {}),
          limit: limit ?? 50,
        }),
    }),

    betaTool({
      name: 'get_timeline',
      description:
        'Return a page\'s dated event log, oldest to newest. Use it for questions about ' +
        'SEQUENCE rather than content: did X happen before Y, was there a reply after I sent ' +
        'something, when did this go quiet. For an email thread the timeline is one entry per ' +
        'message, with sender and date — which is how you tell whether somebody replied.',
      inputSchema: {
        type: 'object',
        properties: {
          slug: { type: 'string', description: 'Page whose timeline you want.' },
        },
        required: ['slug'],
        additionalProperties: false,
      },
      run: async ({ slug }) => getTimeline({ slug }),
    }),

    betaTool({
      name: 'resolve_slugs',
      description:
        'Check that page slugs exist and return their titles. Use it to confirm a slug before ' +
        'citing it, or to disambiguate a partial slug.',
      inputSchema: {
        type: 'object',
        properties: {
          slugs: {
            type: 'array',
            items: { type: 'string' },
            description: 'Slugs to resolve.',
          },
        },
        required: ['slugs'],
        additionalProperties: false,
      },
      run: async ({ slugs }) => resolveSlugs({ slugs }),
    }),
  ];
}
