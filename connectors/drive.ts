/**
 * Google Drive collector — metadata only, no file contents.
 *
 * Contents are deliberately not downloaded (02-data-model.md §drive_file). The
 * questions in scope are about provenance and sharing — "did I send it", "what
 * did I submit" — not about what is inside the PDF. Downloading would multiply
 * ingest time and embedding cost for no gain against the eval set.
 */

import { google } from 'googleapis';
import type { drive_v3 } from 'googleapis';
import type { OAuth2Client } from 'google-auth-library';
import { config } from './config';
import type { DriveFile } from './types';
import { normalizeEmail, uniq } from './normalize';
import { fileUnchanged, type IngestState } from './state';

export interface DriveCollectionStats {
  considered: number;
  collected: number;
  skippedByBound: number;
  skippedUnchanged: number;
}

/**
 * Fields are requested explicitly rather than with `*`: Drive charges quota by
 * response size, and `permissions` in particular is expensive to include for
 * files that do not need it.
 */
const FIELDS =
  'nextPageToken,' +
  'files(id,name,mimeType,size,md5Checksum,createdTime,modifiedTime,webViewLink,' +
  'owners(emailAddress),permissions(emailAddress,type,role))';

function toDriveFile(raw: drive_v3.Schema$File): DriveFile | null {
  if (!raw.id || !raw.name) return null;

  const owners = uniq(
    (raw.owners ?? []).map((o) => normalizeEmail(o.emailAddress ?? '')).filter(Boolean),
  );

  // Only explicit per-user grants are "shared with". `anyone` (link sharing)
  // and `domain` grants name no individual, so they would answer the question
  // "who did I share this with?" with a falsehood.
  const sharedWith = uniq(
    (raw.permissions ?? [])
      .filter((p) => p.type === 'user' && p.emailAddress)
      .map((p) => normalizeEmail(p.emailAddress as string))
      .filter((addr) => addr && !owners.includes(addr)),
  );

  return {
    file_id: raw.id,
    name: raw.name,
    mime: raw.mimeType ?? 'application/octet-stream',
    size: Number(raw.size ?? 0), // Google-native docs report no size
    md5: raw.md5Checksum ?? null, // …and no checksum
    owners,
    shared_with: sharedWith,
    created_at: raw.createdTime ?? new Date(0).toISOString(),
    modified_at: raw.modifiedTime ?? raw.createdTime ?? new Date(0).toISOString(),
    web_view_link: raw.webViewLink ?? `https://drive.google.com/file/d/${raw.id}/view`,
  };
}

export async function collectFiles(
  auth: OAuth2Client,
  state: IngestState,
  onProgress?: (done: number) => void,
): Promise<{ files: DriveFile[]; stats: DriveCollectionStats }> {
  const drive = google.drive({ version: 'v3', auth });
  const stats: DriveCollectionStats = {
    considered: 0,
    collected: 0,
    skippedByBound: 0,
    skippedUnchanged: 0,
  };

  // Exclude folders: they are containers, not documents, and would dilute
  // search results with pages that can never answer a question.
  const clauses = ['trashed = false', "mimeType != 'application/vnd.google-apps.folder'"];

  // Date-bound only if explicitly configured. Default is count-bounded, newest
  // first — see config.ingest.driveWindowDays for why.
  if (config.ingest.driveWindowDays > 0) {
    const since = new Date(
      Date.now() - config.ingest.driveWindowDays * 24 * 60 * 60 * 1000,
    ).toISOString();
    clauses.push(`modifiedTime > '${since}'`);
  }

  const query = clauses.join(' and ');

  const files: DriveFile[] = [];
  let pageToken: string | undefined;

  do {
    const { data } = await drive.files.list({
      q: query,
      fields: FIELDS,
      pageSize: 100,
      pageToken,
      orderBy: 'modifiedTime desc',
      // Include files shared with the user, not just files they own — a
      // take-home brief sent by a company lives in the former.
      supportsAllDrives: false,
    });

    for (const raw of data.files ?? []) {
      stats.considered += 1;

      if (files.length >= config.ingest.maxFiles) {
        stats.skippedByBound += 1;
        continue;
      }
      if (raw.id && raw.modifiedTime && fileUnchanged(state, raw.id, raw.modifiedTime)) {
        stats.skippedUnchanged += 1;
        continue;
      }

      const file = toDriveFile(raw);
      if (file) {
        files.push(file);
        state.drive[file.file_id] = file.modified_at;
        stats.collected += 1;
        onProgress?.(files.length);
      }
    }

    pageToken = data.nextPageToken ?? undefined;
  } while (pageToken && files.length < config.ingest.maxFiles);

  return { files, stats };
}
