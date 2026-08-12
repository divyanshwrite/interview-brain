/**
 * The linker: derives people, companies and applications from source pages,
 * then writes the typed edges that make cross-source questions answerable.
 *
 * Contains no LLM (REQ-LNK-01) and is convergent — re-running produces the
 * same edges and no duplicate pages (REQ-LNK-06).
 *
 * Spec: 02-data-model.md §Edges, §Application status derivation
 */

import { config } from './config';
import { joinAll } from './join';
import { addLink, capturePage } from './gbrain';
import { renderApplication, renderPerson, slugs } from './render';
import type {
  Application,
  ApplicationStatus,
  DriveFile,
  Edge,
  EmailThread,
  Person,
  RejectedJoin,
} from './types';
import { companyDomainOf, displayNameFrom, isNoiseSender, slugify, uniq } from './normalize';

export interface LinkReport {
  people: number;
  applications: number;
  edges: Record<string, number>;
  rejected: RejectedJoin[];
}

/** Addresses belonging to the operator, which never become `people/` pages. */
function ownerAddresses(files: readonly DriveFile[]): Set<string> {
  const owners = new Set<string>();
  for (const f of files) f.owners.forEach((o) => owners.add(o));
  if (process.env.OWNER_EMAIL) owners.add(process.env.OWNER_EMAIL.toLowerCase());
  return owners;
}

/* ------------------------------------------------------------------ people */

/**
 * Fold addresses into humans (REQ-LNK-04).
 *
 * Folding key: display name within a company domain. Two addresses at the same
 * company with the same display name are the same person; two addresses at
 * different companies are not, even with the same name — people change jobs,
 * and merging those would silently attribute one employer's correspondence to
 * another.
 */
function derivePeople(
  threads: readonly EmailThread[],
  owners: ReadonlySet<string>,
): { people: Person[]; addressToSlug: Map<string, string>; threadsOf: Map<string, string[]> } {
  interface Draft {
    emails: Set<string>;
    displayName: string;
    company: string | null;
    firstSeen: string;
    lastSeen: string;
    threads: Set<string>;
  }

  const drafts = new Map<string, Draft>();
  const addressToSlug = new Map<string, string>();

  for (const thread of threads) {
    for (const address of thread.participants) {
      if (owners.has(address)) continue;
      // `noreply@stripe.com` is a mailbox, not a human. Giving it a person
      // page pollutes "who do I know" answers and the people/ directory.
      if (isNoiseSender(address)) continue;

      const company = companyDomainOf(address);
      const display = displayNameFrom(address);
      const key = `${company ?? 'personal'}::${slugify(display)}`;

      const existing = drafts.get(key);
      if (existing) {
        existing.emails.add(address);
        existing.threads.add(slugs.thread(thread.thread_id));
        if (thread.date_first < existing.firstSeen) existing.firstSeen = thread.date_first;
        if (thread.date_last > existing.lastSeen) existing.lastSeen = thread.date_last;
      } else {
        drafts.set(key, {
          emails: new Set([address]),
          displayName: display,
          company,
          firstSeen: thread.date_first,
          lastSeen: thread.date_last,
          threads: new Set([slugs.thread(thread.thread_id)]),
        });
      }
    }
  }

  const people: Person[] = [];
  const threadsOf = new Map<string, string[]>();

  for (const draft of drafts.values()) {
    const slug = slugify(
      draft.company ? `${draft.displayName}-${draft.company.split('.')[0]}` : draft.displayName,
    );
    const emails = [...draft.emails].sort();

    people.push({
      slug,
      display_name: draft.displayName,
      emails,
      company: draft.company,
      first_seen: draft.firstSeen,
      last_seen: draft.lastSeen,
      thread_count: draft.threads.size,
    });

    emails.forEach((e) => addressToSlug.set(e, slugs.person(slug)));
    threadsOf.set(slugs.person(slug), [...draft.threads].sort());
  }

  return { people, addressToSlug, threadsOf };
}

/* ------------------------------------------------------ application status */

const includesAny = (haystack: string, needles: readonly string[]): boolean =>
  needles.some((n) => haystack.includes(n));

/**
 * Derive a status from thread evidence (02-data-model.md).
 *
 * Rules are ordered by finality — a rejection after an interview is still a
 * rejection — and only INBOUND text is considered for outcome signals. That
 * distinction matters: the applicant writing "looking forward to the
 * interview" must not promote the application to `interview`.
 */
function deriveStatus(
  threads: readonly EmailThread[],
  owners: ReadonlySet<string>,
  hasSubmission: boolean,
): { status: ApplicationStatus; evidence: EmailThread; assertedAt: string } {
  const byRecency = [...threads].sort((a, b) => b.date_last.localeCompare(a.date_last));
  const rules = config.statusRules;

  const inboundText = (t: EmailThread): string =>
    t.messages
      .filter((m) => !owners.has(m.from))
      .map((m) => `${t.subject} ${m.body}`)
      .join(' ')
      .toLowerCase();

  const check = (
    predicate: (t: EmailThread) => boolean,
  ): EmailThread | undefined => byRecency.find(predicate);

  const offer = check((t) => includesAny(inboundText(t), rules.offer));
  if (offer) return { status: 'offer', evidence: offer, assertedAt: offer.date_last };

  const rejected = check((t) => includesAny(inboundText(t), rules.rejected));
  if (rejected) return { status: 'rejected', evidence: rejected, assertedAt: rejected.date_last };

  // Submitted beats "take-home sent": an outbound message carrying an
  // attachment, in a thread where a take-home was requested.
  if (hasSubmission) {
    const submitted = check(
      (t) =>
        t.messages.some((m) => owners.has(m.from) && m.attachments.length > 0) &&
        includesAny(inboundText(t), rules.takeHome),
    );
    if (submitted) {
      return { status: 'take_home_submitted', evidence: submitted, assertedAt: submitted.date_last };
    }
  }

  const interview = check((t) => includesAny(inboundText(t), rules.interview));
  if (interview) {
    return { status: 'interview', evidence: interview, assertedAt: interview.date_last };
  }

  const takeHome = check((t) => includesAny(inboundText(t), rules.takeHome));
  if (takeHome) {
    return { status: 'take_home_sent', evidence: takeHome, assertedAt: takeHome.date_last };
  }

  const newest = byRecency[0];
  const ageDays = (Date.now() - Date.parse(newest.date_last)) / 86_400_000;
  return {
    status: ageDays > config.staleAfterDays ? 'stale' : 'applied',
    evidence: newest,
    assertedAt: newest.date_last,
  };
}

/**
 * Group threads into applications by company domain (REQ-LNK-05).
 *
 * A company is only treated as an application when the correspondence actually
 * looks like a job process. Without that gate, every vendor a user emails
 * would become an "application" — noise that would wreck the T2-JOBS answer.
 */
function deriveApplications(
  threads: readonly EmailThread[],
  owners: ReadonlySet<string>,
  attachedFiles: ReadonlyMap<string, string[]>,
): Application[] {
  const byCompany = new Map<string, EmailThread[]>();

  for (const thread of threads) {
    if (thread.noise) continue;
    const domains = uniq(
      thread.participants
        .filter((p) => !owners.has(p))
        .map(companyDomainOf)
        .filter((d): d is string => d !== null),
    );
    for (const domain of domains) {
      byCompany.set(domain, [...(byCompany.get(domain) ?? []), thread]);
    }
  }

  const rules = config.statusRules;
  const applications: Application[] = [];

  /**
   * Does this single thread read like part of a hiring process?
   *
   * Two conditions, both required.
   *
   * The keyword gate alone is far too loose on real mail: on a 117-thread
   * inbox it promoted chess.com and a vendor newsletter to "job application",
   * because words like "interview" and "your application" turn up constantly
   * in marketing copy. The fixture corpus was too clean to show this.
   *
   * The second condition is the discriminating one: you do not have a job
   * application at a company you have never written to. A marketing blast is
   * inbound-only, so requiring at least one OUTBOUND message removes that
   * whole class without touching genuine applications — which always contain
   * at least the message where you applied.
   */
  const isHiringThread = (t: EmailThread): boolean => {
    const text = `${t.subject} ${t.messages.map((m) => m.body).join(' ')}`.toLowerCase();
    const gate = config.hiringGate;

    // An unambiguous phrase is sufficient on its own. This is what keeps
    // web-form applications — where the company writes and you never reply.
    if (includesAny(text, gate.strong)) return true;

    // A generic word only counts if the user actually wrote to them. Rules out
    // marketing and legal notices that merely contain "interview" or "role".
    return includesAny(text, gate.weak) && t.messages.some((m) => owners.has(m.from));
  };

  for (const [domain, allCompanyThreads] of byCompany) {
    // Filter per-thread, not per-company. A contact at a company you are
    // interviewing with may also be a client: grouping every thread at the
    // domain would file the consulting contract as a job-application
    // artifact and inflate both the evidence list and the submitted files.
    const companyThreads = allCompanyThreads.filter(isHiringThread);
    if (companyThreads.length === 0) continue;

    const threadSlugs = companyThreads.map((t) => slugs.thread(t.thread_id)).sort();
    const submissions = uniq(threadSlugs.flatMap((s) => attachedFiles.get(s) ?? []));
    const { status, evidence, assertedAt } = deriveStatus(
      companyThreads,
      owners,
      submissions.length > 0,
    );

    applications.push({
      slug: slugify(`${domain.split('.')[0]}`),
      company: domain,
      role: extractRole(companyThreads),
      status,
      status_asserted_at: assertedAt,
      status_evidence: slugs.thread(evidence.thread_id),
      thread_slugs: threadSlugs,
      submission_slugs: submissions,
    });
  }

  return applications;
}

/** Pull a role title out of a subject line, e.g. "Northwind — Backend Engineer take-home". */
function extractRole(threads: readonly EmailThread[]): string | null {
  const pattern =
    /\b((?:senior|staff|principal|lead|junior)?\s*(?:backend|frontend|full[- ]?stack|platform|software|data|infrastructure|site reliability)\s*(?:engineer|developer))\b/i;
  for (const t of threads) {
    const match = t.subject.match(pattern);
    if (match) {
      return match[1]
        .trim()
        .replace(/\s+/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase());
    }
  }
  return null;
}

/* ------------------------------------------------------------------- entry */

export async function runLinker(
  threads: readonly EmailThread[],
  files: readonly DriveFile[],
  opts: { dryRun?: boolean } = {},
): Promise<LinkReport> {
  const owners = ownerAddresses(files);
  const edges: Edge[] = [];
  const counts: Record<string, number> = {};
  const bump = (type: string) => (counts[type] = (counts[type] ?? 0) + 1);

  // --- attachment <-> Drive file -------------------------------------------
  const { matches, rejected } = joinAll(threads, files);
  const attachedFiles = new Map<string, string[]>();
  for (const m of matches) {
    const to = slugs.file(m.file.file_id);
    edges.push({ from: m.threadSlug, to, type: 'attached_file' });
    attachedFiles.set(m.threadSlug, uniq([...(attachedFiles.get(m.threadSlug) ?? []), to]));
  }

  // --- people ---------------------------------------------------------------
  const { people, addressToSlug, threadsOf } = derivePeople(threads, owners);

  for (const thread of threads) {
    const threadSlug = slugs.thread(thread.thread_id);
    for (const address of thread.participants) {
      const personSlug = addressToSlug.get(address);
      if (personSlug) edges.push({ from: threadSlug, to: personSlug, type: 'participant' });
    }
  }

  for (const f of files) {
    const fileSlug = slugs.file(f.file_id);
    for (const address of f.shared_with) {
      const personSlug = addressToSlug.get(address);
      if (personSlug) edges.push({ from: fileSlug, to: personSlug, type: 'shared_with' });
    }
  }

  // --- applications ---------------------------------------------------------
  const applications = deriveApplications(threads, owners, attachedFiles);
  for (const app of applications) {
    const appSlug = slugs.application(app.slug);
    for (const t of app.thread_slugs) edges.push({ from: appSlug, to: t, type: 'evidence' });
    for (const s of app.submission_slugs) edges.push({ from: appSlug, to: s, type: 'submission' });
  }

  if (opts.dryRun) {
    edges.forEach((e) => bump(e.type));
    return { people: people.length, applications: applications.length, edges: counts, rejected };
  }

  // --- write derived pages, then edges -------------------------------------
  for (const person of people) {
    const slug = slugs.person(person.slug);
    await capturePage(slug, renderPerson(person, threadsOf.get(slug) ?? []), 'person');
  }
  for (const app of applications) {
    await capturePage(slugs.application(app.slug), renderApplication(app), 'application');
  }

  // Edges last: both endpoints must exist before a link is written.
  for (const edge of dedupeEdges(edges)) {
    await addLink(edge);
    bump(edge.type);
  }

  return { people: people.length, applications: applications.length, edges: counts, rejected };
}

/**
 * Standalone entry point: re-run the linker against the corpus ingest already
 * persisted, without re-fetching from Google.
 *
 *   bun run link             re-derive people/applications and edges
 *   bun run link --dry-run   report only
 *
 * This is the tight loop for tuning join and status heuristics — re-collecting
 * 117 threads to re-test a keyword rule wastes minutes per iteration.
 */
if (import.meta.main) {
  const { readFile } = await import('node:fs/promises');
  const { join } = await import('node:path');

  const corpusPath = join(config.paths.brainRoot, '.corpus.json');
  let corpus: { threads: EmailThread[]; files: DriveFile[] };
  try {
    corpus = JSON.parse(await readFile(corpusPath, 'utf8'));
  } catch {
    console.error(`No corpus at ${corpusPath}. Run \`bun run ingest\` first.`);
    process.exit(1);
  }

  const dryRun = process.argv.includes('--dry-run');
  const report = await runLinker(corpus.threads, corpus.files, { dryRun });

  console.log(`${report.people} people, ${report.applications} applications`);
  console.log(
    'edges: ' +
      (Object.entries(report.edges)
        .map(([t, n]) => `${t}=${n}`)
        .join(', ') || 'none'),
  );
  if (report.rejected.length) {
    console.log(`\n${report.rejected.length} join(s) refused:`);
    for (const r of report.rejected) {
      console.log(`  [${r.reason}] ${r.attachment} in ${r.thread_slug} — ${r.detail}`);
    }
  }
  if (dryRun) console.log('\n--dry-run: nothing written.');
}

function dedupeEdges(edges: readonly Edge[]): Edge[] {
  const seen = new Set<string>();
  return edges.filter((e) => {
    const key = `${e.from}|${e.type}|${e.to}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
