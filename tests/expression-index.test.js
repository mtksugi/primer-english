import test from 'node:test';
import assert from 'node:assert/strict';
import { loadExpressions } from '../web/expression-index.js';

test('one entry per normalized phrase retains distinct meanings and de-duplicates sources', async () => {
  const first = { id: 'one', title: 'First', show_title: 'Garden', expressions: [
    { term: 'Take root', meaning_ja: '根付く' }, { term: 'TAKE  ROOT', meaning_ja: '根付く' },
    { term: 'acorn', meaning_ja: 'どんぐり' },
  ] };
  const second = { id: 'two', title: 'Second', show_title: 'City', expressions: [
    { term: 'take root', meaning_ja: '定着する' }, { term: 'take root', meaning_ja: '根付く' },
  ] };
  const entries = await loadExpressions(async path => path === 'review?after='
    ? { episodes: [first], next: 'two' } : { episodes: [second], next: null }, () => true);
  assert.deepEqual(entries.map(e => e.term), ['acorn', 'Take root']);
  assert.deepEqual([...entries[1].meanings.get('根付く').keys()], ['one', 'two']);
  assert.deepEqual([...entries[1].meanings.get('定着する').keys()], ['two']);
});

test('leaving the review stops additional batch requests', async () => {
  let reads = 0;
  const entries = await loadExpressions(async () => {
    reads++;
    return { episodes: [], next: 'next' };
  }, () => false);
  assert.equal(reads, 1);
  assert.deepEqual(entries, []);
});
