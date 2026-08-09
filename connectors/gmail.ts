/**
 * Gmail collector — deterministic, no LLM (recipes/email-to-brain.md pattern:
 * "code for data, LLMs for judgment").
 *
 * Ingests at THREAD granularity (REQ-ING-03). Handles pagination, dedup,
 * permalink construction, noise flagging, and quoted-reply stripping so that
 * no downstream consumer has to.
 */

import { google } from 'googleapis';
import type { gmail_v1 } from 'googleapis';
import type { OAuth2Client } from 'google-auth-library';
import { config } from './config';
import type { Attachment, EmailMessage, EmailThread } from './types';
import { isNoiseSender, normalizeEmail, stripQuotedReply, uniq } from './normalize';
import { gmailAfterQuery, type IngestState, threadUnchanged } from './state';

export interface GmailCollectionStats {
  considered: number;
  collected: number;
  skippedByBound: number;
  skippedUnchanged: number;
}

function header(headers: gmail_v1.Schema$MessagePartHeader[] | undefined, name: string): string {
  return headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? '';
}

/** Split an address-list header, respecting quoted display names containing commas. */
function splitAddresses(raw: string): string[] {
  if (!raw.trim()) return [];
  const out: string[] = [];
  let buf = '';
  let inQuotes = false;
  for (const ch of raw) {
    if (ch === '"') inQuotes = !inQuotes;
    if (ch === ',' && !inQuotes) {
      out.push(buf);
      buf = '';
    } else {
      buf += ch;
    }
  }
  out.push(buf);
  return out.map(normalizeEmail).filter((a) => a.includes('@'));
}

const decodeB64Url = (data: string): string =>
  Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');

/**
 * Walk the MIME tree for the best text body, preferring text/plain.
 *
 * text/plain first because text/html would need tag stripping, and a bad HTML
 * strip silently injects markup into the embedded text — which corrupts
 * retrieval in a way that is hard to notice.
 */
function extractBody(payload: gmail_v1.Schema$MessagePart | undefined): string {
  if (!payload) return '';

  const plain: string[] = [];
  const html: string[] = [];

  const walk = (part: gmail_v1.Schema$MessagePart): void => {
    const mime = part.mimeType ?? '';
    const data = part.body?.data;
    if (data) {
      if (mime === 'text/plain') plain.push(decodeB64Url(data));
      else if (mime === 'text/html') html.push(decodeB64Url(data));
    }
    part.parts?.forEach(walk);
  };
  walk(payload);

  if (plain.length) return plain.join('\n');
  if (html.length) return htmlToText(html.join('\n'));
  return '';
}

function htmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractAttachments(payload: gmail_v1.Schema$MessagePart | undefined): Attachment[] {
  const out: Attachment[] = [];
  const walk = (part: gmail_v1.Schema$MessagePart): void => {
    // A part is an attachment when it has a filename and an attachmentId;
    // inline images have a filename but live under a `cid:` content-id.
    if (part.filename && part.body?.attachmentId) {
      out.push({
        filename: part.filename,
        size: Number(part.body.size ?? 0),
        mime: part.mimeType ?? 'application/octet-stream',
      });
    }
    part.parts?.forEach(walk);
  };
  walk(payload ?? {});
  return out;
}

function toIso(internalDate: string | null | undefined, fallbackHeader: string): string {
  if (internalDate) {
    const ms = Number(internalDate);
    if (Number.isFinite(ms) && ms > 0) return new Date(ms).toISOString();
  }
  const parsed = Date.parse(fallbackHeader);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : new Date(0).toISOString();
}

/**
 * Gmail permalinks are built here, from the thread ID (REQ-ING-05). A model
 * asked to produce one will confidently invent a plausible-looking URL.
 */
function permalinkFor(threadId: string): string {
  return `https://mail.google.com/mail/u/0/#all/${threadId}`;
}

function toThread(raw: gmail_v1.Schema$Thread): EmailThread | null {
  const rawMessages = raw.messages ?? [];
  if (!raw.id || rawMessages.length === 0) return null;

  const messages: EmailMessage[] = rawMessages.map((m) => {
    const headers = m.payload?.headers;
    const from = normalizeEmail(header(headers, 'From'));
    return {
      message_id: m.id ?? '',
      from,
      to: splitAddresses(header(headers, 'To')),
      cc: splitAddresses(header(headers, 'Cc')),
      date: toIso(m.internalDate, header(headers, 'Date')),
      body: stripQuotedReply(extractBody(m.payload)),
      attachments: extractAttachments(m.payload),
    };
  });

  messages.sort((a, b) => a.date.localeCompare(b.date));

  const labels = uniq(rawMessages.flatMap((m) => m.labelIds ?? []));
  const fromAddresses = uniq(messages.map((m) => m.from).filter(Boolean));
  const participants = uniq([
    ...fromAddresses,
    ...messages.flatMap((m) => [...m.to, ...m.cc]),
  ]).filter(Boolean);

  // Noise is a property of the thread's senders, not of any one message:
  // a human replying into an automated thread makes it worth reading.
  const noise = fromAddresses.length > 0 && fromAddresses.every(isNoiseSender);

  return {
    thread_id: raw.id,
    subject: header(rawMessages[0]?.payload?.headers, 'Subject'),
    participants,
    from_addresses: fromAddresses,
    messages,
    labels,
    is_unread: labels.includes('UNREAD'),
    noise,
    date_first: messages[0].date,
    date_last: messages[messages.length - 1].date,
    attachments: messages.flatMap((m) => m.attachments),
    permalink: permalinkFor(raw.id),
  };
}

export async function collectThreads(
  auth: OAuth2Client,
  state: IngestState,
  onProgress?: (done: number, total: number) => void,
): Promise<{ threads: EmailThread[]; stats: GmailCollectionStats }> {
  const gmail = google.gmail({ version: 'v1', auth });
  const stats: GmailCollectionStats = {
    considered: 0,
    collected: 0,
    skippedByBound: 0,
    skippedUnchanged: 0,
  };

  // 1. Page through thread IDs inside the window, up to the cap.
  const ids: string[] = [];
  let pageToken: string | undefined;
  const query = gmailAfterQuery();

  do {
    const { data } = await gmail.users.threads.list({
      userId: 'me',
      q: query,
      maxResults: 100,
      pageToken,
    });

    for (const t of data.threads ?? []) {
      stats.considered += 1;
      if (ids.length >= config.ingest.maxThreads) {
        stats.skippedByBound += 1;
        continue;
      }
      if (t.id) ids.push(t.id);
    }
    pageToken = data.nextPageToken ?? undefined;
  } while (pageToken && ids.length < config.ingest.maxThreads);

  // 2. Fetch each thread in full. Sequential on purpose — Gmail's per-user
  //    rate limit is easy to trip with a parallel fan-out, and a 429 partway
  //    through costs more than the time saved.
  const threads: EmailThread[] = [];
  for (const [index, id] of ids.entries()) {
    const { data } = await gmail.users.threads.get({ userId: 'me', id, format: 'full' });

    const marker = String(data.historyId ?? '');
    if (marker && threadUnchanged(state, id, marker)) {
      stats.skippedUnchanged += 1;
      onProgress?.(index + 1, ids.length);
      continue;
    }

    const thread = toThread(data);
    if (thread) {
      threads.push(thread);
      state.gmail[id] = marker;
      stats.collected += 1;
    }
    onProgress?.(index + 1, ids.length);
  }

  return { threads, stats };
}
