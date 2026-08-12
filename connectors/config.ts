/**
 * Tunables. Everything here is data rather than a literal at a call site, so
 * that changing ingest bounds or status heuristics is a config edit and not a
 * code change (REQ-ING-06, 02-data-model.md §Application status derivation).
 */

import { homedir } from 'node:os';
import { join } from 'node:path';

const num = (key: string, fallback: number): number => {
  const raw = process.env[key];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export const config = {
  /** Ingest bounds — REQ-ING-06. */
  ingest: {
    /** Gmail lookback. Email is recency-biased, so a window is the right bound. */
    windowDays: num('INGEST_WINDOW_DAYS', 120),
    maxThreads: num('INGEST_MAX_THREADS', 400),

    /**
     * Drive is bounded by COUNT, not by date — `driveWindowDays: 0` means no
     * date filter, newest first, capped at `maxFiles`.
     *
     * Date-bounding Drive actively breaks the cross-source join: an email sent
     * last week routinely attaches a file created two years ago, and excluding
     * that file turns a resolvable `attached_file` edge into a missing one.
     * Found the hard way — a 120-day window returned 0 of this account's
     * Drive files because the newest was 5 months old.
     *
     * Set INGEST_DRIVE_WINDOW_DAYS to re-impose a window if a huge Drive makes
     * the count cap bite in the wrong place.
     */
    driveWindowDays: num('INGEST_DRIVE_WINDOW_DAYS', 0),
    maxFiles: num('INGEST_MAX_FILES', 500),
  },

  paths: {
    brainRoot: process.env.BRAIN_ROOT ?? join(process.cwd(), 'brain'),
    state: join(process.cwd(), 'connectors', 'state.json'),
    googleTokens: process.env.GOOGLE_TOKEN_PATH ?? join(homedir(), '.personal-brain', 'google-tokens.json'),
  },

  /**
   * Read-only scopes only — REQ-ING-01. Adding a write scope here should fail
   * review; nothing in this codebase mutates Google state.
   */
  google: {
    scopes: [
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/drive.readonly',
      'https://www.googleapis.com/auth/drive.metadata.readonly',
    ],
    oauthPort: num('OAUTH_LOOPBACK_PORT', 4571),
  },

  /**
   * Automated senders. These are FLAGGED (`noise: true`), never dropped —
   * "find the email from Stripe about the failed payment" is precisely a
   * question about an automated sender (REQ-ING-08).
   */
  noiseSenders: [
    'noreply',
    'no-reply',
    'donotreply',
    'do-not-reply',
    'notifications@',
    'notification@',
    'mailer-daemon',
    'postmaster',
    'bounce',
    'calendar-notification',
  ],

  /** Domains that say nothing about employer, so `works_at` is not inferred. */
  publicEmailDomains: [
    'gmail.com',
    'googlemail.com',
    'outlook.com',
    'hotmail.com',
    'yahoo.com',
    'icloud.com',
    'me.com',
    'proton.me',
    'protonmail.com',
    'aol.com',
  ],

  /**
   * Application status heuristics, in evaluation order. First match wins and
   * the matching thread becomes `status_evidence`. Terms are matched
   * case-insensitively against subject + body.
   */
  statusRules: {
    offer: ['offer letter', 'we are pleased to offer', 'offer of employment', 'extend an offer'],
    rejected: [
      'unfortunately',
      'not moving forward',
      'decided not to proceed',
      'other candidates',
      'will not be proceeding',
      'regret to inform',
    ],
    interview: [
      'schedule a call',
      'interview',
      'chat with the team',
      'next round',
      'onsite',
      'availability for a call',
    ],
    // Deliberately NOT bare 'assignment' or 'exercise'. Both are polysemous:
    // "legal wants the IP assignment narrowed" in a contract thread matched
    // the bare term and filed a consulting contract as a job-application
    // submission. Phrases only.
    takeHome: [
      'take-home',
      'take home',
      'takehome',
      'coding challenge',
      'coding exercise',
      'tech task',
      'technical assignment',
      'take-home assignment',
    ],
    applied: ['applied', 'application received', 'thanks for applying', 'your application'],
  },

  /**
   * Gate deciding whether a thread belongs to a job application at all.
   * Separate from `statusRules`, which only runs on threads that already
   * passed this gate and can therefore afford to be looser.
   *
   * Two tiers, because one flat keyword list fails in both directions on real
   * mail. Measured on a 117-thread inbox:
   *   - flat list           -> chess.com, a vendor newsletter and an Anthropic
   *                            PRIVACY POLICY update all became "applications"
   *                            (the last one on the bare word "interview")
   *   - flat list + outbound -> zero applications, because a web-form
   *                            application produces an inbound-only thread
   *
   * So: `strong` phrases are unambiguous enough to stand alone, and `weak`
   * words only count when the user actually wrote back.
   */
  hiringGate: {
    strong: [
      'thanks for applying',
      'thank you for applying',
      'application received',
      'we received your application',
      'your application for',
      'your application to',
      'take-home',
      'take home assignment',
      'coding challenge',
      'technical assignment',
      'offer letter',
      'we are pleased to offer',
      'extend an offer',
      'phone screen',
      'technical interview',
      'schedule an interview',
      'interview invitation',
      'regret to inform',
      'not moving forward',
      'decided not to proceed',
      'will not be proceeding',
      'hiring team',
      'recruiting team',
    ],
    weak: [
      'interview',
      'applied',
      'application',
      'candidate',
      'recruiter',
      'hiring',
      'schedule a call',
      'availability for a call',
      'next round',
      'onsite',
      'the role',
      'this role',
    ],
  },

  /** Evidence older than this makes an application `stale`. */
  staleAfterDays: num('APPLICATION_STALE_DAYS', 45),
} as const;

export type Config = typeof config;
