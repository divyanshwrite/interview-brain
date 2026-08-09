/**
 * Ingest state — cursor plus seen-ID sets, so re-runs are incremental and
 * idempotent (REQ-ING-07).
 *
 * gbrain's `capture` is content-addressed, so re-writing an unchanged page is
 * already a cheap no-op on the storage side. This layer exists one level up:
 * it avoids the *network* cost of re-fetching thread bodies from Gmail, which
 * is the slow part of a re-run.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { config } from './config';

export interface IngestState {
  version: 1;
  lastRunAt: string | null;
  /** thread_id -> historyId/etag-ish marker, so unchanged threads are skipped. */
  gmail: Record<string, string>;
  /** file_id -> modifiedTime. */
  drive: Record<string, string>;
}

const EMPTY: IngestState = { version: 1, lastRunAt: null, gmail: {}, drive: {} };

export async function loadState(): Promise<IngestState> {
  try {
    const parsed = JSON.parse(await readFile(config.paths.state, 'utf8')) as IngestState;
    // A schema bump invalidates the cursor rather than risking a partial read.
    return parsed.version === 1 ? { ...EMPTY, ...parsed } : { ...EMPTY };
  } catch {
    return { ...EMPTY };
  }
}

export async function saveState(state: IngestState): Promise<void> {
  await writeFile(
    config.paths.state,
    JSON.stringify({ ...state, lastRunAt: new Date().toISOString() }, null, 2),
    'utf8',
  );
}

export function threadUnchanged(state: IngestState, id: string, marker: string): boolean {
  return state.gmail[id] === marker;
}

export function fileUnchanged(state: IngestState, id: string, modifiedTime: string): boolean {
  return state.drive[id] === modifiedTime;
}

/** Oldest timestamp the ingest window admits (REQ-ING-06). */
export function windowStart(now = new Date()): Date {
  return new Date(now.getTime() - config.ingest.windowDays * 24 * 60 * 60 * 1000);
}

/** Gmail query fragment for the window, e.g. `after:2026/04/11`. */
export function gmailAfterQuery(now = new Date()): string {
  const d = windowStart(now);
  return `after:${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}
