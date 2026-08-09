/**
 * Tests for the pure normalization layer.
 *
 * These functions decide whether an attachment matches a Drive file, so a bug
 * here becomes a wrong edge, which becomes a confident wrong answer — the
 * exact failure mode REQ-LNK-03 exists to prevent. Run: `bun test`.
 */

import { describe, expect, test } from 'bun:test';
import {
  companyDomainOf,
  displayNameFrom,
  excerpt,
  isNoiseSender,
  normalizeEmail,
  normalizeFilename,
  slugify,
  stripQuotedReply,
  yamlList,
  yamlString,
} from './normalize';

describe('normalizeEmail', () => {
  test('strips display name and angle brackets, lowercases', () => {
    expect(normalizeEmail('"Priya S." <Priya@Acme.COM>')).toBe('priya@acme.com');
    expect(normalizeEmail('  Bob@Example.com  ')).toBe('bob@example.com');
    expect(normalizeEmail('mailto:x@y.com')).toBe('x@y.com');
  });
});

describe('displayNameFrom', () => {
  test('prefers the quoted display name', () => {
    expect(displayNameFrom('"Priya Sharma" <priya@acme.com>')).toBe('Priya Sharma');
  });

  test('falls back to a title-cased local part', () => {
    expect(displayNameFrom('priya.sharma@acme.com')).toBe('Priya Sharma');
  });
});

describe('companyDomainOf', () => {
  test('returns the domain for a corporate address', () => {
    expect(companyDomainOf('priya@acme.com')).toBe('acme.com');
  });

  test('returns null for public providers, which imply no employer', () => {
    expect(companyDomainOf('someone@gmail.com')).toBeNull();
    expect(companyDomainOf('someone@icloud.com')).toBeNull();
  });
});

describe('isNoiseSender', () => {
  test('flags automated senders', () => {
    expect(isNoiseSender('noreply@stripe.com')).toBe(true);
    expect(isNoiseSender('notifications@github.com')).toBe(true);
    expect(isNoiseSender('MAILER-DAEMON@mx.google.com')).toBe(true);
  });

  test('does not flag humans', () => {
    expect(isNoiseSender('priya@acme.com')).toBe(false);
  });
});

describe('normalizeFilename', () => {
  test('applies the full normalization chain from the spec', () => {
    expect(normalizeFilename('Copy of Contract_Draft v3 (1).PDF')).toBe('contract-draft-v3.pdf');
  });

  test('is idempotent', () => {
    const once = normalizeFilename('My  Report_final (2).docx');
    expect(normalizeFilename(once)).toBe(once);
  });

  test('preserves the extension and handles no-extension names', () => {
    expect(normalizeFilename('Notes.MD')).toBe('notes.md');
    expect(normalizeFilename('README')).toBe('readme');
  });

  test('distinct files do not collide', () => {
    expect(normalizeFilename('contract-v1.pdf')).not.toBe(normalizeFilename('contract-v2.pdf'));
  });
});

describe('slugify', () => {
  test('preserves digits — regression guard', () => {
    // A previous over-escaped character class silently stripped 0-9 here,
    // which would have collapsed `acme-2026` and `acme-2027` to one slug.
    expect(slugify('Acme 2026 Backend Engineer')).toBe('acme-2026-backend-engineer');
  });

  test('folds accents rather than dropping the letter', () => {
    expect(slugify('Café Résumé 42')).toBe('cafe-resume-42');
  });

  test('collapses separators and trims', () => {
    expect(slugify('  --Hello,   World!--  ')).toBe('hello-world');
  });
});

describe('stripQuotedReply', () => {
  test('cuts a Gmail-style quote chain', () => {
    const body = 'Here is the draft.\n\nOn Mon, Jul 1, 2026 at 9:12 AM Priya wrote:\n> old\n> older';
    expect(stripQuotedReply(body)).toBe('Here is the draft.');
  });

  test('cuts an Outlook original-message block', () => {
    const body = 'Thanks!\n\n-----Original Message-----\nFrom: someone';
    expect(stripQuotedReply(body)).toBe('Thanks!');
  });

  test('cuts at an RFC 3676 signature separator', () => {
    expect(stripQuotedReply('Real content.\n\n--\nPriya\nAcme Corp')).toBe('Real content.');
  });

  test('leaves an unquoted body intact', () => {
    expect(stripQuotedReply('Just a plain note.')).toBe('Just a plain note.');
  });

  test('does not duplicate content across a reply chain', () => {
    // The point of stripping: the same paragraph must not be embedded twice.
    const stripped = stripQuotedReply('New reply.\n\nOn Tue Jul 2 2026 at 10:00 AM x wrote:\nNew reply.');
    expect(stripped.split('New reply.').length - 1).toBe(1);
  });
});

describe('excerpt', () => {
  test('returns short text unchanged', () => {
    expect(excerpt('short', 100)).toBe('short');
  });

  test('truncates on a word boundary with an ellipsis', () => {
    const out = excerpt('alpha beta gamma delta epsilon zeta', 20);
    expect(out.endsWith('…')).toBe(true);
    expect(out.length).toBeLessThanOrEqual(21);
    expect(out).not.toContain('  ');
  });
});

describe('yaml helpers', () => {
  test('escapes embedded single quotes by doubling', () => {
    expect(yamlString("Priya's draft")).toBe("'Priya''s draft'");
  });

  test('renders empty and populated lists', () => {
    expect(yamlList([])).toBe('[]');
    expect(yamlList(['a@b.com', 'c@d.com'])).toBe("['a@b.com', 'c@d.com']");
  });

  test('a subject containing a quote survives a YAML round-trip', async () => {
    const { default: matter } = await import('gray-matter');
    const subject = "Re: Priya's contract — v3 (final)";
    const page = `---\nsubject: ${yamlString(subject)}\n---\n\nbody\n`;
    expect(matter(page).data.subject).toBe(subject);
  });
});
