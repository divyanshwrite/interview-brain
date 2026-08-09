/**
 * A synthetic corpus that exercises every eval case in spec/04-eval-plan.md.
 *
 * This exists for three reasons:
 *   1. The pipeline is buildable and testable before Google credentials exist.
 *   2. Eval cases need a corpus with KNOWN ground truth — you cannot assert
 *      "Priya replied" against a real mailbox that changes under you.
 *   3. The demo can be recorded without putting real personal mail on screen.
 *
 * It emits the same `EmailThread[]` / `DriveFile[]` the real collectors emit,
 * so everything downstream is identical. Nothing here is special-cased.
 *
 * Run: `bun run fixtures`
 */

import type { Attachment, DriveFile, EmailMessage, EmailThread } from './types';
import { isNoiseSender, uniq } from './normalize';

/** Anchor so relative dates ("this week") stay meaningful as the demo ages. */
const NOW = new Date();
const day = (offset: number): string => {
  const d = new Date(NOW.getTime() + offset * 24 * 60 * 60 * 1000);
  d.setUTCHours(10, 30, 0, 0);
  return d.toISOString();
};

const ME = 'me@example.com';

/* ------------------------------------------------------------- drive files */

const drivePermalink = (id: string) => `https://drive.google.com/file/d/${id}/view`;

function file(
  id: string,
  name: string,
  size: number,
  over: Partial<DriveFile> = {},
): DriveFile {
  return {
    file_id: id,
    name,
    mime: name.endsWith('.pdf')
      ? 'application/pdf'
      : name.endsWith('.docx')
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : name.endsWith('.xlsx')
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : name.endsWith('.png')
            ? 'image/png'
            : 'application/octet-stream',
    size,
    md5: null,
    owners: [ME],
    shared_with: [],
    created_at: day(-40),
    modified_at: day(-40),
    web_view_link: drivePermalink(id),
    ...over,
  };
}

export const FIXTURE_FILES: DriveFile[] = [
  // T2-CONTRACT: matches the attachment in the Priya thread exactly.
  file('drv-contract-v3', 'contract-draft-v3.pdf', 128401, {
    shared_with: ['priya@acme.com'],
    created_at: day(-32),
    modified_at: day(-31),
  }),

  // T2-JOBS: the take-home actually submitted to Northwind.
  file('drv-northwind-takehome', 'Northwind Take-Home - Divyansh.pdf', 240122, {
    created_at: day(-12),
    modified_at: day(-11),
  }),

  // T1-SHARED: shared with two recruiters last month.
  file('drv-resume', 'resume-divyansh-2026.pdf', 98211, {
    shared_with: ['priya@acme.com', 'dan@northwind.io'],
    created_at: day(-45),
    modified_at: day(-30),
  }),

  // T2-SUBMITTED discriminator: never emailed to anyone.
  file('drv-q3-notes', 'Q3 planning notes.docx', 45120, {
    created_at: day(-25),
    modified_at: day(-20),
  }),
  file('drv-budget', 'budget-2026.xlsx', 61233, {
    created_at: day(-60),
    modified_at: day(-18),
  }),

  // REQ-LNK-03 demo: two files identical in name AND size. Any attachment
  // matching them must produce NO edge.
  file('drv-mock-a', 'design-mock-v2.png', 77400, { created_at: day(-22) }),
  file('drv-mock-b', 'design-mock-v2.png', 77400, { created_at: day(-21) }),

  // REQ-LNK-03 demo: same name as an attachment, different byte size — a
  // later revision. Must produce NO edge rather than claiming v1 was sent.
  file('drv-proposal', 'proposal-v1.pdf', 71000, { created_at: day(-15) }),
];

/* ----------------------------------------------------------------- threads */

function msg(
  from: string,
  to: string[],
  date: string,
  body: string,
  attachments: Attachment[] = [],
): EmailMessage {
  return {
    message_id: `msg-${Math.abs(hash(`${from}${date}${body}`))}`,
    from,
    to,
    cc: [],
    date,
    body: body.trim(),
    attachments,
  };
}

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return h;
}

const att = (filename: string, size: number, mime = 'application/pdf'): Attachment => ({
  filename,
  size,
  mime,
});

/** Assemble a thread, deriving every field the collectors would derive. */
function thread(
  id: string,
  subject: string,
  messages: EmailMessage[],
  opts: { labels?: string[] } = {},
): EmailThread {
  const sorted = [...messages].sort((a, b) => a.date.localeCompare(b.date));
  const fromAddresses = uniq(sorted.map((m) => m.from));
  const labels = opts.labels ?? ['INBOX'];

  return {
    thread_id: id,
    subject,
    participants: uniq([...fromAddresses, ...sorted.flatMap((m) => [...m.to, ...m.cc])]),
    from_addresses: fromAddresses,
    messages: sorted,
    labels,
    is_unread: labels.includes('UNREAD'),
    noise: fromAddresses.length > 0 && fromAddresses.every(isNoiseSender),
    date_first: sorted[0].date,
    date_last: sorted[sorted.length - 1].date,
    attachments: sorted.flatMap((m) => m.attachments),
    permalink: `https://mail.google.com/mail/u/0/#all/${id}`,
  };
}

export const FIXTURE_THREADS: EmailThread[] = [
  // ---- T2-CONTRACT: sent the draft, and she replied. ----------------------
  thread(
    'thr-contract-priya',
    'Contract draft for the consulting engagement',
    [
      msg(
        ME,
        ['priya@acme.com'],
        day(-31),
        `Hi Priya,\n\nAttaching the third draft of the consulting contract. I've folded in your notes on the payment schedule and the IP clause.\n\nLet me know if the termination terms look right to you.`,
        [att('contract-draft-v3.pdf', 128401)],
      ),
      msg(
        'priya@acme.com',
        [ME],
        day(-29),
        `Thanks for sending this over. I've read through the draft.\n\nThe payment schedule works. One thing on the IP clause — legal wants the assignment to be narrower, scoped to work product only. Can you revise and resend?`,
      ),
      msg(
        ME,
        ['priya@acme.com'],
        day(-28),
        `Understood, will narrow the IP assignment to work product and send v4 this week.`,
      ),
    ],
    { labels: ['INBOX'] },
  ),

  // ---- T2-JOBS: Northwind, take-home submitted. ---------------------------
  thread(
    'thr-northwind',
    'Northwind — Backend Engineer take-home',
    [
      msg(
        'dan@northwind.io',
        [ME],
        day(-18),
        `Hi Divyansh,\n\nThanks for applying to the Backend Engineer role. The next step is a take-home assignment — details attached. Please send your submission within a week.`,
      ),
      msg(
        ME,
        ['dan@northwind.io'],
        day(-11),
        `Hi Dan,\n\nAttaching my completed take-home. The README covers setup and the design decisions.\n\nThanks for the opportunity.`,
        [att('Northwind Take-Home - Divyansh.pdf', 240122)],
      ),
      msg(
        'dan@northwind.io',
        [ME],
        day(-9),
        `Received, thank you. The team is reviewing this week and I'll come back to you with next steps.`,
      ),
    ],
    { labels: ['INBOX'] },
  ),

  // ---- T2-JOBS: Vertex Labs, rejected. ------------------------------------
  thread(
    'thr-vertex',
    'Your application to Vertex Labs',
    [
      msg(
        ME,
        ['hiring@vertex-labs.com'],
        day(-38),
        `Hello,\n\nI'd like to apply for the Platform Engineer role. My resume is attached.`,
        [att('resume-divyansh-2026.pdf', 98211)],
      ),
      msg(
        'hiring@vertex-labs.com',
        [ME],
        day(-24),
        `Thank you for your interest in Vertex Labs.\n\nUnfortunately we've decided not to proceed with your application at this time. We had a very strong field and went with other candidates whose experience was a closer match.\n\nWe'd welcome an application for future openings.`,
      ),
    ],
    { labels: ['INBOX'] },
  ),

  // ---- T2-JOBS: Acme, interview stage. ------------------------------------
  thread(
    'thr-acme-role',
    'Acme — Senior Engineer role, next steps',
    [
      msg(
        ME,
        ['priya@acme.com'],
        day(-20),
        `Hi Priya,\n\nFollowing up on the Senior Engineer opening we discussed. Formally applying — happy to share more detail on the platform work.`,
      ),
      msg(
        'priya@acme.com',
        [ME],
        day(-6),
        `Great to hear from you. We'd like to schedule a call with the team — would you have availability for a call next week? An hour, mostly systems design.`,
      ),
    ],
    { labels: ['INBOX'] },
  ),

  // ---- T1-STRIPE: automated sender. Flagged noise, must stay findable. ----
  thread(
    'thr-stripe',
    'Action required: your payment failed',
    [
      msg(
        'noreply@stripe.com',
        [ME],
        day(-4),
        `We were unable to process your payment of $49.00 for the Pro plan.\n\nReason: the card on file was declined (insufficient funds). We'll retry in 3 days. To avoid interruption, update your payment method.\n\nInvoice: INV-2026-0841`,
      ),
    ],
    { labels: ['INBOX', 'UNREAD'] },
  ),

  // ---- T1-UNREAD: recent, unread, human. ----------------------------------
  thread(
    'thr-unread-review',
    'Design review notes — can you take a look?',
    [
      msg(
        'priya@acme.com',
        [ME],
        day(-2),
        `Left comments on the architecture doc. Main question is whether the ingest path should be synchronous. Can you take a look before Thursday?`,
      ),
    ],
    { labels: ['INBOX', 'UNREAD'] },
  ),

  // ---- More noise, so the noise filter has something to discriminate. -----
  thread(
    'thr-github',
    '[GitHub] Your weekly digest',
    [
      msg(
        'notifications@github.com',
        [ME],
        day(-3),
        `Here's what happened in your repositories this week. 4 pull requests merged, 2 issues opened.`,
      ),
    ],
    { labels: ['INBOX', 'UNREAD'] },
  ),

  // ---- REQ-LNK-03: ambiguous attachment. Must yield NO edge. --------------
  thread(
    'thr-design-mock',
    'Updated design mock',
    [
      msg(
        ME,
        ['priya@acme.com'],
        day(-19),
        `Here's the v2 mock with the revised nav.`,
        [att('design-mock-v2.png', 77400, 'image/png')],
      ),
    ],
    { labels: ['INBOX'] },
  ),

  // ---- REQ-LNK-03: size mismatch. Must yield NO edge. ---------------------
  thread(
    'thr-proposal',
    'Proposal draft',
    [
      msg(
        ME,
        ['dan@northwind.io'],
        day(-16),
        `Sending the first cut of the proposal for review.`,
        [att('proposal-v1.pdf', 52300)],
      ),
    ],
    { labels: ['INBOX'] },
  ),
];

export function fixtureCorpus(): { threads: EmailThread[]; files: DriveFile[] } {
  return { threads: FIXTURE_THREADS, files: FIXTURE_FILES };
}

if (import.meta.main) {
  const { threads, files } = fixtureCorpus();
  console.log(`Fixture corpus: ${threads.length} threads, ${files.length} Drive files`);
  console.log(`  noise threads   : ${threads.filter((t) => t.noise).length}`);
  console.log(`  unread threads  : ${threads.filter((t) => t.is_unread).length}`);
  console.log(`  with attachments: ${threads.filter((t) => t.attachments.length > 0).length}`);
  console.log('\nIngest with: bun run ingest --fixtures');
}
