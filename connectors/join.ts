/**
 * Deterministic record linkage between Gmail attachments and Drive files.
 *
 * This is the join that makes both Tier-2 questions answerable, so it is
 * pure, total, and has no LLM anywhere near it (REQ-LNK-01).
 *
 * The governing asymmetry (REQ-LNK-03): a MISSING edge degrades the answer to
 * "I don't know", which is acceptable. A WRONG edge produces a confident wrong
 * answer, which is the worst outcome on the rubric. So every rule below fails
 * closed — when in doubt, emit nothing and log why.
 *
 * Spec: 02-data-model.md §Attachment matching
 */

import type { Attachment, DriveFile, RejectedJoin } from './types';
import { normalizeFilename } from './normalize';
import { slugs } from './render';

export type MatchReason = 'exact_name_size' | 'md5';

export interface AttachmentMatch {
  /** Slug of the thread the attachment came from. Carried through so callers
   *  never have to recover it by object identity. */
  threadSlug: string;
  attachment: Attachment;
  file: DriveFile;
  reason: MatchReason;
}

export interface JoinOutcome {
  matches: AttachmentMatch[];
  rejected: RejectedJoin[];
}

/**
 * Resolve one attachment against the Drive corpus.
 *
 * Rules, in force order:
 *   1. MD5 equal                     -> match (survives renames)
 *   2. normalized name + size equal  -> match
 *   3. more than one survivor        -> no edge, AMBIGUOUS
 *   4. name matches, size differs    -> no edge, SIZE_MISMATCH
 *   5. size matches, name does not   -> no edge, NAME_MISMATCH
 *
 * Rule 4 matters more than it looks: different bytes mean a different
 * revision, and "you sent Priya the contract" is wrong if you actually sent
 * v2 and the Drive copy is v3.
 *
 * Rule 5 exists because size collisions are common and carry no semantic
 * weight — two unrelated PDFs are the same length surprisingly often.
 */
export function matchAttachment(
  attachment: Attachment,
  files: readonly DriveFile[],
  threadSlug: string,
): { match: AttachmentMatch | null; rejected: RejectedJoin | null } {
  const wantedName = normalizeFilename(attachment.filename);

  // Rule 1 — checksum. Gmail does not expose an attachment MD5 today, so this
  // path only fires when a collector supplies one; kept because it is the
  // strongest signal available and costs nothing.
  const byMd5 = files.filter(
    (f) => f.md5 && attachmentMd5(attachment) && f.md5 === attachmentMd5(attachment),
  );
  if (byMd5.length === 1) {
    return { match: { threadSlug, attachment, file: byMd5[0], reason: 'md5' }, rejected: null };
  }
  if (byMd5.length > 1) {
    return {
      match: null,
      rejected: ambiguous(threadSlug, attachment, byMd5, 'multiple Drive files share this MD5'),
    };
  }

  // Rule 2 — normalized name AND exact byte size.
  const exact = files.filter(
    (f) => normalizeFilename(f.name) === wantedName && f.size === attachment.size,
  );
  if (exact.length === 1) {
    return { match: { threadSlug, attachment, file: exact[0], reason: 'exact_name_size' }, rejected: null };
  }
  if (exact.length > 1) {
    return {
      match: null,
      rejected: ambiguous(
        threadSlug,
        attachment,
        exact,
        'multiple Drive files share this name and size',
      ),
    };
  }

  // Rule 4 — name matched but size did not. Different revision.
  const nameOnly = files.filter((f) => normalizeFilename(f.name) === wantedName);
  if (nameOnly.length > 0) {
    return {
      match: null,
      rejected: {
        reason: 'SIZE_MISMATCH',
        thread_slug: threadSlug,
        attachment: attachment.filename,
        candidates: nameOnly.map((f) => slugs.file(f.file_id)),
        detail:
          `name matches but size differs (attachment ${attachment.size} B vs ` +
          `${nameOnly.map((f) => `${f.size} B`).join(', ')}) — likely a different revision`,
      },
    };
  }

  // Rule 5 — size matched but name did not. Coincidence, not evidence.
  const sizeOnly = files.filter((f) => f.size === attachment.size && attachment.size > 0);
  if (sizeOnly.length > 0) {
    return {
      match: null,
      rejected: {
        reason: 'NAME_MISMATCH',
        thread_slug: threadSlug,
        attachment: attachment.filename,
        candidates: sizeOnly.map((f) => slugs.file(f.file_id)),
        detail: 'size matches but filename does not; size alone is not evidence',
      },
    };
  }

  // No candidate at all. Not a rejection — the file simply is not in Drive
  // (forwarded from elsewhere, or outside the ingest window).
  return { match: null, rejected: null };
}

function ambiguous(
  threadSlug: string,
  attachment: Attachment,
  candidates: readonly DriveFile[],
  detail: string,
): RejectedJoin {
  return {
    reason: 'AMBIGUOUS',
    thread_slug: threadSlug,
    attachment: attachment.filename,
    candidates: candidates.map((f) => slugs.file(f.file_id)),
    detail,
  };
}

/**
 * Gmail's attachment metadata carries no checksum. Kept as a seam so a
 * collector that can compute one (by downloading the part) can supply it
 * without changing the matcher.
 */
function attachmentMd5(attachment: Attachment & { md5?: string }): string | null {
  return attachment.md5 ?? null;
}

/** Resolve every attachment across every thread. */
export function joinAll(
  threads: ReadonlyArray<{ thread_id: string; attachments: Attachment[] }>,
  files: readonly DriveFile[],
): JoinOutcome {
  const matches: AttachmentMatch[] = [];
  const rejected: RejectedJoin[] = [];

  for (const thread of threads) {
    const threadSlug = slugs.thread(thread.thread_id);
    for (const attachment of thread.attachments) {
      const outcome = matchAttachment(attachment, files, threadSlug);
      if (outcome.match) matches.push(outcome.match);
      if (outcome.rejected) rejected.push(outcome.rejected);
    }
  }

  return { matches, rejected };
}
