/**
 * Ingest orchestrator: collect -> render -> capture -> link.
 *
 *   bun run ingest --fixtures     synthetic corpus (no Google credentials)
 *   bun run ingest                real Gmail + Drive
 *   bun run ingest --dry-run      report only, write nothing
 *
 * The `--fixtures` path is not a mock: it goes through exactly the same
 * render, capture and link code as real data. Only the collector differs.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { config } from './config';
import { ensureAvailable, capturePage } from './gbrain';
import { RESOLVER_MD, renderDriveFile, renderThread, slugs } from './render';
import { runLinker } from './link';
import { loadState, saveState } from './state';
import type { DriveFile, EmailThread } from './types';

interface Flags {
  fixtures: boolean;
  dryRun: boolean;
}

function parseFlags(argv: readonly string[]): Flags {
  return {
    fixtures: argv.includes('--fixtures'),
    dryRun: argv.includes('--dry-run'),
  };
}

/** Persisted so `bun run link` can re-run the linker without re-fetching. */
const CORPUS_PATH = join(config.paths.brainRoot, '.corpus.json');

async function writeBrainFile(relativePath: string, content: string): Promise<void> {
  const full = join(config.paths.brainRoot, relativePath);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, content, 'utf8');
}

async function collect(flags: Flags): Promise<{ threads: EmailThread[]; files: DriveFile[] }> {
  if (flags.fixtures) {
    const { fixtureCorpus } = await import('./fixtures');
    const corpus = fixtureCorpus();
    console.log(
      `Fixture corpus: ${corpus.threads.length} threads, ${corpus.files.length} Drive files`,
    );
    return corpus;
  }

  const { getAuthorizedClient } = await import('./auth');
  const { collectThreads } = await import('./gmail');
  const { collectFiles } = await import('./drive');

  const auth = await getAuthorizedClient({ interactive: false });
  const state = await loadState();

  console.log(
    `Collecting (window ${config.ingest.windowDays}d, max ${config.ingest.maxThreads} threads)…`,
  );

  const { threads, stats: gmailStats } = await collectThreads(auth, state, (done, total) => {
    if (done % 25 === 0 || done === total) {
      process.stdout.write(`\r  Gmail: ${done}/${total} threads`);
    }
  });
  process.stdout.write('\n');

  const { files, stats: driveStats } = await collectFiles(auth, state);

  console.log(
    `  Gmail: ${gmailStats.collected} new, ${gmailStats.skippedUnchanged} unchanged, ` +
      `${gmailStats.skippedByBound} beyond bound (of ${gmailStats.considered} considered)`,
  );
  console.log(
    `  Drive: ${driveStats.collected} new, ${driveStats.skippedUnchanged} unchanged, ` +
      `${driveStats.skippedByBound} beyond bound (of ${driveStats.considered} considered)`,
  );

  // A dry run must not advance the cursor. Persisting it would make the next
  // real run report "0 new, N unchanged" and write nothing — the dry run would
  // silently consume the very work it was previewing.
  if (!flags.dryRun) await saveState(state);

  return { threads, files };
}

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2));

  const version = await ensureAvailable();
  console.log(`${version}\n`);

  const { threads, files } = await collect(flags);

  if (threads.length === 0 && files.length === 0) {
    console.log('\nNothing new to ingest.');
    return;
  }

  if (flags.dryRun) {
    const report = await runLinker(threads, files, { dryRun: true });
    printLinkReport(report);
    console.log('\n--dry-run: nothing written.');
    return;
  }

  // 1. Source pages. Written to disk as well as captured, so the brain repo
  //    stays the human-readable source of truth (02-data-model.md).
  await writeBrainFile('RESOLVER.md', RESOLVER_MD);

  console.log('\nWriting source pages…');
  for (const thread of threads) {
    const slug = slugs.thread(thread.thread_id);
    const markdown = renderThread(thread);
    await writeBrainFile(`${slug}.md`, markdown);
    await capturePage(slug, markdown, 'email_thread');
  }
  console.log(`  ${threads.length} email threads`);

  for (const file of files) {
    const slug = slugs.file(file.file_id);
    const markdown = renderDriveFile(file);
    await writeBrainFile(`${slug}.md`, markdown);
    await capturePage(slug, markdown, 'drive_file');
  }
  console.log(`  ${files.length} Drive files`);

  await mkdir(config.paths.brainRoot, { recursive: true });
  await writeFile(CORPUS_PATH, JSON.stringify({ threads, files }, null, 2), 'utf8');

  // 2. Derived pages and edges.
  console.log('\nLinking…');
  const report = await runLinker(threads, files);
  printLinkReport(report);

  console.log('\nDone. Verify with: gbrain doctor --json | head -5');
}

function printLinkReport(report: Awaited<ReturnType<typeof runLinker>>): void {
  console.log(`  ${report.people} people, ${report.applications} applications`);

  const edgeSummary = Object.entries(report.edges)
    .map(([type, n]) => `${type}=${n}`)
    .join(', ');
  console.log(`  edges: ${edgeSummary || 'none'}`);

  if (report.rejected.length > 0) {
    // Surfaced loudly on purpose: when a Tier-2 answer looks wrong, this list
    // is the first place to look (REQ-LNK-03).
    console.log(`\n  ${report.rejected.length} join(s) refused — no edge written:`);
    for (const r of report.rejected) {
      console.log(`    [${r.reason}] ${r.attachment} in ${r.thread_slug}`);
      console.log(`      ${r.detail}`);
      if (r.candidates.length) console.log(`      candidates: ${r.candidates.join(', ')}`);
    }
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(`\n${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
