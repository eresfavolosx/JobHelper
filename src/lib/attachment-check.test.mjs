import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fingerprint } from '../../public/attachment-check-v1.js';

test('attachment identity follows bytes even when names or metadata change', async () => {
  const a = '%PDF-1.7\n%example\n%%EOF';
  const hash = await fingerprint(new File([a], 'resume.pdf'));
  assert.equal(hash, createHash('sha256').update(a).digest('hex'));
  assert.equal(hash, await fingerprint(new File([a], 'renamed.pdf')));
  assert.notEqual(hash, await fingerprint(new File([a + ' '], 'resume.pdf')));
});

test('missing, oversized, empty and mislabeled inputs fail before comparison', async () => {
  for (const file of [undefined, {size: 25_000_001}, new File([], 'empty.pdf')]) {
    await assert.rejects(fingerprint(file), /nonempty PDF/);
  }
  await assert.rejects(fingerprint(new File(['plain text'], 'wrong.pdf')), /PDF header/);
});
