/**
 * Tests for the attachment <-> Drive file join.
 *
 * The bias under test is REQ-LNK-03: every ambiguous case must produce NO
 * edge. A test that asserts a match is asserting correctness; a test that
 * asserts a rejection is asserting safety, and there are deliberately more of
 * the latter.
 */

import { describe, expect, test } from 'bun:test';
import { joinAll, matchAttachment } from './join';
import type { Attachment, DriveFile } from './types';

const file = (over: Partial<DriveFile> = {}): DriveFile => ({
  file_id: 'f1',
  name: 'contract-draft-v3.pdf',
  mime: 'application/pdf',
  size: 128401,
  md5: null,
  owners: ['me@example.com'],
  shared_with: [],
  created_at: '2026-07-01T08:00:00Z',
  modified_at: '2026-07-01T08:00:00Z',
  web_view_link: 'https://drive.google.com/file/d/f1/view',
  ...over,
});

const attachment = (over: Partial<Attachment> = {}): Attachment => ({
  filename: 'contract-draft-v3.pdf',
  size: 128401,
  mime: 'application/pdf',
  ...over,
});

const T = 'sources/gmail/t1';

describe('matches', () => {
  test('exact normalized name + size produces an edge', () => {
    const { match, rejected } = matchAttachment(attachment(), [file()], T);
    expect(rejected).toBeNull();
    expect(match?.reason).toBe('exact_name_size');
    expect(match?.file.file_id).toBe('f1');
  });

  test('name normalization bridges cosmetic differences', () => {
    // "Copy of Contract_Draft v3 (1).PDF" and "contract-draft-v3.pdf" are the
    // same file as far as a human is concerned, and the sizes agree.
    const { match } = matchAttachment(
      attachment({ filename: 'Copy of Contract_Draft v3 (1).PDF' }),
      [file()],
      T,
    );
    expect(match?.file.file_id).toBe('f1');
  });

  test('MD5 wins over a renamed file', () => {
    const att = { ...attachment({ filename: 'totally-different.pdf' }), md5: 'abc123' } as Attachment;
    const { match } = matchAttachment(att, [file({ md5: 'abc123' })], T);
    expect(match?.reason).toBe('md5');
  });
});

describe('rejections — fail closed', () => {
  test('same name, different size -> SIZE_MISMATCH, no edge', () => {
    // The revision trap: claiming v2 was sent when Drive holds v3.
    const { match, rejected } = matchAttachment(attachment({ size: 99999 }), [file()], T);
    expect(match).toBeNull();
    expect(rejected?.reason).toBe('SIZE_MISMATCH');
    expect(rejected?.detail).toContain('different revision');
  });

  test('same size, different name -> NAME_MISMATCH, no edge', () => {
    const { match, rejected } = matchAttachment(
      attachment({ filename: 'unrelated-invoice.pdf' }),
      [file()],
      T,
    );
    expect(match).toBeNull();
    expect(rejected?.reason).toBe('NAME_MISMATCH');
  });

  test('two identical candidates -> AMBIGUOUS, no edge', () => {
    const { match, rejected } = matchAttachment(
      attachment(),
      [file({ file_id: 'f1' }), file({ file_id: 'f2' })],
      T,
    );
    expect(match).toBeNull();
    expect(rejected?.reason).toBe('AMBIGUOUS');
    expect(rejected?.candidates).toEqual(['sources/drive/f1', 'sources/drive/f2']);
  });

  test('duplicate MD5 -> AMBIGUOUS, no edge', () => {
    const att = { ...attachment(), md5: 'dupe' } as Attachment;
    const { match, rejected } = matchAttachment(
      att,
      [file({ file_id: 'f1', md5: 'dupe' }), file({ file_id: 'f2', md5: 'dupe', name: 'other.pdf' })],
      T,
    );
    expect(match).toBeNull();
    expect(rejected?.reason).toBe('AMBIGUOUS');
  });

  test('no candidate at all is silent, not a rejection', () => {
    // The file was forwarded from elsewhere or predates the ingest window.
    // That is ordinary, not an anomaly worth surfacing.
    const { match, rejected } = matchAttachment(
      attachment({ filename: 'nowhere.pdf', size: 1 }),
      [file()],
      T,
    );
    expect(match).toBeNull();
    expect(rejected).toBeNull();
  });

  test('zero-size attachments never match on size alone', () => {
    const { match, rejected } = matchAttachment(
      attachment({ filename: 'empty.txt', size: 0 }),
      [file({ name: 'other.pdf', size: 0 })],
      T,
    );
    expect(match).toBeNull();
    expect(rejected).toBeNull();
  });
});

describe('joinAll', () => {
  test('resolves across threads and keeps matches and rejections separate', () => {
    const threads = [
      { thread_id: 't1', attachments: [attachment()] },
      { thread_id: 't2', attachments: [attachment({ size: 12 })] },
    ];
    const { matches, rejected } = joinAll(threads, [file()]);

    expect(matches).toHaveLength(1);
    expect(matches[0].file.file_id).toBe('f1');
    expect(rejected).toHaveLength(1);
    expect(rejected[0].thread_slug).toBe('sources/gmail/t2');
  });

  test('is pure — repeated runs give identical output', () => {
    const threads = [{ thread_id: 't1', attachments: [attachment()] }];
    const a = joinAll(threads, [file()]);
    const b = joinAll(threads, [file()]);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});
