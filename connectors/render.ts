/**
 * Domain objects -> gbrain markdown pages.
 *
 * Every page follows gbrain's two-layer convention: compiled truth above the
 * `---` rule (always current, rewritten freely), append-only timeline below it.
 * "What is true now?" reads the top; "what happened?" reads the bottom.
 *
 * Two constraints drive the formatting:
 *   - Sections are headed, because gbrain chunks on document structure and an
 *     undifferentiated blob retrieves badly.
 *   - Every link is built here from an ID, never by a model (REQ-ING-05).
 *
 * Spec: 02-data-model.md
 */

import type { Application, DriveFile, EmailThread, Person } from './types';
import { excerpt, yamlList, yamlString } from './normalize';

export const slugs = {
  thread: (threadId: string) => `sources/gmail/${threadId}`,
  file: (fileId: string) => `sources/drive/${fileId}`,
  person: (slug: string) => `people/${slug}`,
  company: (slug: string) => `companies/${slug}`,
  application: (slug: string) => `applications/${slug}`,
} as const;

function frontmatter(fields: Array<[string, string]>): string {
  return ['---', ...fields.map(([k, v]) => `${k}: ${v}`), '---'].join('\n');
}

const isoDate = (iso: string) => iso.slice(0, 10);

/* ------------------------------------------------------------------ threads */

export function renderThread(thread: EmailThread): string {
  const fm = frontmatter([
    ['type', 'email_thread'],
    ['source', 'gmail'],
    ['thread_id', yamlString(thread.thread_id)],
    ['title', yamlString(thread.subject || '(no subject)')],
    ['subject', yamlString(thread.subject || '(no subject)')],
    ['participants', yamlList(thread.participants)],
    ['from_addresses', yamlList(thread.from_addresses)],
    ['message_count', String(thread.messages.length)],
    ['date_first', yamlString(thread.date_first)],
    ['date_last', yamlString(thread.date_last)],
    ['effective_date', yamlString(thread.date_last)],
    ['labels', yamlList(thread.labels)],
    ['is_unread', String(thread.is_unread)],
    ['noise', String(thread.noise)],
    ['attachment_names', yamlList(thread.attachments.map((a) => a.filename))],
    ['permalink', yamlString(thread.permalink)],
  ]);

  const attachmentBlock = thread.attachments.length
    ? thread.attachments
        .map((a) => `- \`${a.filename}\` — ${formatBytes(a.size)}, ${a.mime}`)
        .join('\n')
    : '_None._';

  // Reverse-chronological: the timeline convention, and it puts the most
  // recent state first for a reader scanning the page.
  const timeline = [...thread.messages]
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((m) => {
      const atts = m.attachments.length
        ? ` _(attached: ${m.attachments.map((a) => a.filename).join(', ')})_`
        : '';
      const body = excerpt(m.body, 700) || '_(no text body)_';
      return `- **${isoDate(m.date)}** | Gmail — **${m.from}** → ${m.to.join(', ') || '(nobody)'}${atts}\n\n  ${body.replace(/\n/g, '\n  ')}`;
    })
    .join('\n\n');

  return `${fm}

# ${thread.subject || '(no subject)'}

> Email thread with ${thread.participants.length} participant(s), ${thread.messages.length} message(s), ${isoDate(thread.date_first)} to ${isoDate(thread.date_last)}.${thread.noise ? ' Automated sender.' : ''}

## State

- **Status:** ${thread.is_unread ? 'unread' : 'read'}
- **Labels:** ${thread.labels.length ? thread.labels.join(', ') : '_none_'}
- **Last activity:** ${isoDate(thread.date_last)}
- [Open in Gmail](${thread.permalink})

## Participants

${thread.participants.map((p) => `- ${p}`).join('\n')}

## Attachments

${attachmentBlock}

---

## Timeline

${timeline}
`;
}

/* -------------------------------------------------------------------- files */

export function renderDriveFile(file: DriveFile): string {
  const fm = frontmatter([
    ['type', 'drive_file'],
    ['source', 'drive'],
    ['file_id', yamlString(file.file_id)],
    ['title', yamlString(file.name)],
    ['name', yamlString(file.name)],
    ['normalized_name', yamlString(file.name.toLowerCase())],
    ['mime', yamlString(file.mime)],
    ['size', String(file.size)],
    ['md5', file.md5 ? yamlString(file.md5) : 'null'],
    ['owners', yamlList(file.owners)],
    ['shared_with', yamlList(file.shared_with)],
    ['created_at', yamlString(file.created_at)],
    ['modified_at', yamlString(file.modified_at)],
    ['effective_date', yamlString(file.modified_at)],
    ['web_view_link', yamlString(file.web_view_link)],
  ]);

  return `${fm}

# ${file.name}

> Drive file — ${file.mime}, ${formatBytes(file.size)}, last modified ${isoDate(file.modified_at)}.

## State

- **Owners:** ${file.owners.join(', ') || '_unknown_'}
- **Shared with:** ${file.shared_with.length ? file.shared_with.join(', ') : '_nobody outside the owner_'}
- **Created:** ${isoDate(file.created_at)}
- **Modified:** ${isoDate(file.modified_at)}
- [Open in Drive](${file.web_view_link})

---

## Timeline

- **${isoDate(file.modified_at)}** | Drive — File last modified.
- **${isoDate(file.created_at)}** | Drive — File created.
`;
}

/* ------------------------------------------------------------------- people */

export function renderPerson(person: Person, threadSlugs: readonly string[]): string {
  const fm = frontmatter([
    ['type', 'person'],
    ['title', yamlString(person.display_name)],
    ['emails', yamlList(person.emails)],
    ['company', person.company ? yamlString(person.company) : 'null'],
    ['first_seen', yamlString(person.first_seen)],
    ['last_seen', yamlString(person.last_seen)],
    ['thread_count', String(person.thread_count)],
    ['effective_date', yamlString(person.last_seen)],
  ]);

  return `${fm}

# ${person.display_name}

> ${person.company ? `Contact at ${person.company}. ` : ''}Appears in ${person.thread_count} email thread(s), ${isoDate(person.first_seen)} to ${isoDate(person.last_seen)}.

## State

- **Addresses:** ${person.emails.join(', ')}
- **Company:** ${person.company ?? '_unknown_'}
- **First seen:** ${isoDate(person.first_seen)}
- **Last seen:** ${isoDate(person.last_seen)}

## Threads

${threadSlugs.length ? threadSlugs.map((s) => `- [[${s}]]`).join('\n') : '_None._'}

---

## Timeline

- **${isoDate(person.last_seen)}** | Gmail — Most recent correspondence.
- **${isoDate(person.first_seen)}** | Gmail — First correspondence.
`;
}

/* ------------------------------------------------------------- applications */

const STATUS_LABEL: Record<Application['status'], string> = {
  applied: 'Applied — no reply yet',
  screen: 'Screening in progress',
  take_home_sent: 'Take-home received, not yet submitted',
  take_home_submitted: 'Take-home submitted',
  interview: 'Interview scheduled or in progress',
  offer: 'Offer received',
  rejected: 'Rejected',
  stale: 'Stale — no recent activity',
};

export function renderApplication(app: Application): string {
  const fm = frontmatter([
    ['type', 'application'],
    ['title', yamlString(`${app.company}${app.role ? ` — ${app.role}` : ''}`)],
    ['company', yamlString(app.company)],
    ['role', app.role ? yamlString(app.role) : 'null'],
    ['status', yamlString(app.status)],
    ['status_asserted_at', yamlString(app.status_asserted_at)],
    ['status_evidence', yamlString(app.status_evidence)],
    ['effective_date', yamlString(app.status_asserted_at)],
  ]);

  const submissions = app.submission_slugs.length
    ? app.submission_slugs.map((s) => `- [[${s}]]`).join('\n')
    : '_No submitted file identified._';

  return `${fm}

# ${app.company}${app.role ? ` — ${app.role}` : ''}

> **${STATUS_LABEL[app.status]}** as of ${isoDate(app.status_asserted_at)}.

## State

- **Company:** ${app.company}
- **Role:** ${app.role ?? '_not stated in correspondence_'}
- **Status:** \`${app.status}\` — ${STATUS_LABEL[app.status]}
- **Status evidence:** [[${app.status_evidence}]]

## Submitted files

${submissions}

## Correspondence

${app.thread_slugs.map((s) => `- [[${s}]]`).join('\n')}

---

## Timeline

- **${isoDate(app.status_asserted_at)}** | Derived — Status set to \`${app.status}\` from [[${app.status_evidence}]].
`;
}

/* -------------------------------------------------------------------- misc */

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'unknown size';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 && unit > 0 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/**
 * The brain's filing decision tree. gbrain's convention requires this at the
 * brain root and expects an agent to consult it before creating any page.
 */
export const RESOLVER_MD = `# RESOLVER

Decision tree for filing a page. Walk it in order; the first match wins.

1. **Is it a verbatim record of one external object?**
   - A Gmail thread -> \`sources/gmail/<thread_id>\`
   - A Drive file -> \`sources/drive/<file_id>\`
   - Source pages are written by collectors and are never hand-edited. They are
     overwritten wholesale on change.

2. **Is it a human?** -> \`people/<slug>\`
   One page per human, not per address. Multiple addresses for the same person
   fold into one page's \`emails\` list.

3. **Is it an organisation?** -> \`companies/<slug>\`

4. **Is it a job application?** -> \`applications/<company>-<role>\`
   The cross-source join entity: links the threads that evidence it and the
   Drive file that was submitted.

5. **Nothing fits** -> \`inbox/\`
   A non-empty inbox is a signal that the schema needs to evolve, not a
   dumping ground.

## Rules

- **One primary home per entity.** MECE applies to directories, not to reality:
  a person who is also a hiring manager gets one page in \`people/\`, with typed
  edges expressing the rest.
- **Compiled truth above the rule, timeline below it.** Above is rewritten to
  stay current; below is append-only evidence.
- **Every derived claim cites its source page.** A status with no evidence slug
  is a bug.
- **Edges are computed, never guessed.** See spec/02-data-model.md.
`;
