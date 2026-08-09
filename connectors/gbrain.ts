/**
 * Thin wrapper over the gbrain CLI — the WRITE path only.
 *
 * Writes go through the local CLI rather than HTTP MCP on purpose: gbrain
 * treats local CLI callers as trusted (`ctx.remote === false`), which is what
 * lets `capture` record real provenance instead of a server stamp. Remote
 * callers get `mcp:put_page` stamped over whatever they send.
 *
 * The read path is the opposite — see lib/mcp.ts. Nothing on the query path
 * shells out (REQ-OPS-02).
 *
 * Verified against gbrain 0.42.75.0; command names recorded in
 * 02-data-model.md §Amendments.
 */

import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Edge } from './types';

const GBRAIN_BIN = process.env.GBRAIN_BIN ?? 'gbrain';

export class GbrainError extends Error {
  constructor(
    message: string,
    readonly args: string[],
    readonly stderr: string,
    readonly code: number | null,
  ) {
    super(message);
    this.name = 'GbrainError';
  }
}

interface RunResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

function run(args: string[], opts: { stdin?: string } = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(GBRAIN_BIN, args, {
      // gbrain lives in ~/.bun/bin, which is not always on a non-login shell's PATH.
      env: { ...process.env, PATH: `${process.env.HOME}/.bun/bin:${process.env.PATH ?? ''}` },
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));

    child.on('error', (err) =>
      reject(new GbrainError(`failed to spawn ${GBRAIN_BIN}: ${err.message}`, args, '', null)),
    );
    child.on('close', (code) => resolve({ stdout, stderr, code }));

    if (opts.stdin !== undefined) {
      child.stdin.write(opts.stdin);
      child.stdin.end();
    }
  });
}

async function runOrThrow(args: string[], opts: { stdin?: string } = {}): Promise<string> {
  const { stdout, stderr, code } = await run(args, opts);
  if (code !== 0) {
    throw new GbrainError(`gbrain ${args[0]} exited ${code}`, args, stderr || stdout, code);
  }
  return stdout;
}

export interface CaptureResult {
  slug: string;
  status: string;
  chunks?: number;
  content_hash?: string;
}

/**
 * Write a page. Content is passed via a temp file rather than stdin because
 * gbrain's own docs flag a ~45KB pipe-buffer ceiling on some platforms, and a
 * long email thread can exceed it.
 *
 * `capture` is content-addressed: identical content yields the same
 * `content_hash`, so re-capturing an unchanged page is a cheap no-op. That is
 * what makes ingest idempotent (REQ-ING-07) without our own dedup layer.
 */
export async function capturePage(
  slug: string,
  markdown: string,
  type: string,
): Promise<CaptureResult> {
  const dir = await mkdtemp(join(tmpdir(), 'pbrain-'));
  const file = join(dir, 'page.md');
  try {
    await writeFile(file, markdown, 'utf8');
    const stdout = await runOrThrow([
      'capture',
      '--file',
      file,
      '--slug',
      slug,
      '--type',
      type,
      '--json',
    ]);
    return parseCaptureJson(stdout, slug);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * gbrain prints a human banner before the JSON body on some paths, so locate
 * the object rather than assuming stdout parses whole.
 */
function parseCaptureJson(stdout: string, slug: string): CaptureResult {
  const start = stdout.indexOf('{');
  const end = stdout.lastIndexOf('}');
  if (start === -1 || end <= start) return { slug, status: 'unknown' };
  try {
    const parsed = JSON.parse(stdout.slice(start, end + 1)) as CaptureResult;
    return { ...parsed, slug: parsed.slug ?? slug };
  } catch {
    return { slug, status: 'unknown' };
  }
}

/** Create a typed edge. Idempotent in gbrain, so the linker can re-run (REQ-LNK-06). */
export async function addLink(edge: Edge): Promise<void> {
  await runOrThrow([
    'link',
    edge.from,
    edge.to,
    '--link-type',
    edge.type,
    '--link-source',
    'connector',
  ]);
}

/** Append a dated timeline entry. */
export async function addTimelineEntry(slug: string, date: string, text: string): Promise<void> {
  await runOrThrow(['timeline-add', slug, date, text]);
}

export async function addTag(slug: string, tag: string): Promise<void> {
  await runOrThrow(['tag', slug, tag]);
}

/** Read a page back. Used by verification, not by the query path. */
export async function getPage(slug: string): Promise<string | null> {
  const { stdout, code } = await run(['get', slug]);
  return code === 0 ? stdout : null;
}

/** List slugs, optionally filtered by prefix. */
export async function listSlugs(prefix?: string): Promise<string[]> {
  const args = ['list', '-n', '1000'];
  if (prefix) args.push('--slug-prefix', prefix);
  const { stdout, code } = await run(args);
  if (code !== 0) return [];

  return stdout
    .split('\n')
    .map((line) => {
      // Lines look like:  "sources/gmail/abc123  (email_thread)" — take the
      // first path-shaped token and ignore decoration.
      const match = line.match(/([a-z0-9][\w./-]*\/[\w./-]+)/i);
      return match ? match[1] : null;
    })
    .filter((s): s is string => s !== null);
}

export async function ensureAvailable(): Promise<string> {
  const { stdout, code } = await run(['--version']);
  if (code !== 0) {
    throw new GbrainError(
      `gbrain not runnable. Install: bun install -g github:garrytan/gbrain`,
      ['--version'],
      stdout,
      code,
    );
  }
  return stdout.trim();
}
