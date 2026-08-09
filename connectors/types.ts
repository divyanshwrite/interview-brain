/**
 * Domain types shared by every collector and the linker.
 *
 * These are the seam that makes the pipeline testable without Google
 * credentials: `gmail.ts` and `fixtures.ts` both produce `EmailThread[]`, and
 * everything downstream (render, join, link, ingest) consumes only these types
 * and never touches a Google API object.
 *
 * Spec: 02-data-model.md
 */

/** One attachment as Gmail reports it. Gmail exposes no checksum. */
export interface Attachment {
  filename: string;
  size: number;
  mime: string;
}

/** One message inside a thread. Becomes a single timeline entry on the page. */
export interface EmailMessage {
  message_id: string;
  from: string;
  to: string[];
  cc: string[];
  date: string; // ISO 8601
  /** Body with quoted reply chains and signature blocks already stripped. */
  body: string;
  attachments: Attachment[];
}

/**
 * A Gmail thread. Thread, not message, is the ingest unit — "did she reply?" is
 * a within-thread question, and reassembling threads at query time is exactly
 * the kind of reconstruction that produces wrong answers (REQ-ING-03).
 */
export interface EmailThread {
  thread_id: string;
  subject: string;
  /** Every address that appears in from/to/cc across the thread, deduped. */
  participants: string[];
  /** Addresses that sent at least one message. Distinguishes inbound from outbound. */
  from_addresses: string[];
  messages: EmailMessage[];
  labels: string[];
  is_unread: boolean;
  /** Automated sender. Flagged, never dropped — REQ-ING-08. */
  noise: boolean;
  date_first: string;
  date_last: string;
  attachments: Attachment[];
  permalink: string;
}

/**
 * A Drive file. Metadata only — contents are deliberately not downloaded
 * (02-data-model.md §drive_file).
 */
export interface DriveFile {
  file_id: string;
  name: string;
  mime: string;
  size: number;
  /** Drive's MD5. Absent for Google-native docs, which have no byte stream. */
  md5: string | null;
  owners: string[];
  shared_with: string[];
  created_at: string;
  modified_at: string;
  web_view_link: string;
}

/** Derived: one human, possibly several addresses. */
export interface Person {
  slug: string;
  display_name: string;
  emails: string[];
  company: string | null;
  first_seen: string;
  last_seen: string;
  thread_count: number;
}

export type ApplicationStatus =
  | 'applied'
  | 'screen'
  | 'take_home_sent'
  | 'take_home_submitted'
  | 'interview'
  | 'offer'
  | 'rejected'
  | 'stale';

/** Derived: the cross-source join entity. */
export interface Application {
  slug: string;
  company: string;
  role: string | null;
  status: ApplicationStatus;
  status_asserted_at: string;
  /** Slug of the thread that justifies `status`. A status without one is a bug. */
  status_evidence: string;
  thread_slugs: string[];
  submission_slugs: string[];
}

/** A typed edge, as written by the linker via `gbrain link`. */
export interface Edge {
  from: string;
  to: string;
  type:
    | 'attached_file'
    | 'participant'
    | 'shared_with'
    | 'owned_by'
    | 'works_at'
    | 'evidence'
    | 'submission';
}

/**
 * A join the linker refused to make. Surfaced in the run summary so that a
 * wrong Tier-2 answer can be traced to a missing edge rather than guessed at
 * (REQ-LNK-03).
 */
export interface RejectedJoin {
  reason: 'AMBIGUOUS' | 'SIZE_MISMATCH' | 'NAME_MISMATCH';
  thread_slug: string;
  attachment: string;
  candidates: string[];
  detail: string;
}

/** What a collector returns. Counters feed the bounded-ingest report (REQ-ING-06). */
export interface CollectionResult {
  threads: EmailThread[];
  files: DriveFile[];
  stats: {
    considered: number;
    collected: number;
    skippedByBound: number;
    skippedUnchanged: number;
  };
}
