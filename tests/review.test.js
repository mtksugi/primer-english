import test from 'node:test';
import assert from 'node:assert/strict';
import { database } from './db.js';
import { episodePage, reviewPage } from '../worker/library.js';

async function library() {
  const db = database();
  for (const id of ['garden', 'kitchen']) {
    await db.prepare('INSERT INTO shows VALUES (?,?,?,0)').bind(id, id, id).run();
  }
  const words = ['not in audio', 'plant', 'tend', 'seed', 'sow', 'water', 'sprout'];
  const vocabulary = words.map((term, i) => ({
    term, meaning_ja: '意味' + i, start_sec: 10, example_en: term,
  }));
  const segments = [
    { start: 10, text: 'The first speaker pauses.' },
    { start: 10, text: words.slice(1).join(', ') },
    { start: 20, text: words[0] },
  ];
  async function add(id, show, status, date) {
    await db.prepare(`INSERT INTO episodes
      (id,guid,title,description,audio_url,show_id,status,published,primer,segments)
      VALUES(?,?,?,'','',?,?,?,?,?)`).bind(id, id, id, show, status, date,
        JSON.stringify({ vocabulary }), JSON.stringify(segments)).run();
  }
  return { db, add };
}

test('review reuses the audible highlights from existing and newly ready episodes across shows', async () => {
  const { db, add } = await library();
  await add('spring', 'garden', 'ready', '2026-01-01');
  await add('summer', 'kitchen', 'working', '2026-02-01');
  await add('autumn', 'garden', 'failed', '2026-03-01');
  const read = async () => (await reviewPage(db, '1')).episodes;
  const [first] = await read();
  assert.equal((await read()).length, 1);
  const { primer } = await episodePage(db, 'spring');
  assert.deepEqual(first.expressions, primer.vocabulary.slice(0, 5).map(({ term, meaning_ja }) => ({ term, meaning_ja })));
  assert.deepEqual(first.expressions.map(v => v.term), ['plant', 'tend', 'seed', 'sow', 'water']);
  await db.prepare("UPDATE episodes SET status='ready' WHERE id='summer'").run();
  const both = await read();
  assert.deepEqual(both.map(e => [e.id, e.show_title]), [['summer', 'kitchen'], ['spring', 'garden']]);
  assert.deepEqual(both[0].expressions, both[1].expressions);
  await db.prepare("UPDATE episodes SET status='new', primer=NULL WHERE id='spring'").run();
  assert.deepEqual((await read()).map(e => e.id), ['summer']);
});

test('review pagination is bounded and stable for episodes sharing a date', async () => {
  const { db, add } = await library();
  assert.deepEqual(await reviewPage(db, '1'), { episodes: [], hasNext: false });
  for (let i = 0; i < 11; i++) await add(String(i), 'garden', 'ready', '');
  const first = await reviewPage(db, '1');
  const last = await reviewPage(db, '2');
  assert.equal(first.hasNext, true);
  assert.equal(last.hasNext, false);
  assert.equal(first.episodes.length, 10);
  assert.equal(new Set([...first.episodes, ...last.episodes].map(e => e.id)).size, 11);
  for (const invalid of ['0', '-1', '2.1', 'abc', '99999999'])
    await assert.rejects(reviewPage(db, invalid), { status: 400 });
});

test('index cursor continues past hidden rows without skipping an episode after invalidation', async () => {
  const { db, add } = await library();
  const id = n => n.toString(16).padStart(32, '0');
  for (let i = 1; i <= 12; i++) await add(id(i), 'garden', 'ready', '');
  await db.prepare("UPDATE episodes SET primer='{}' WHERE id=?").bind(id(10)).run();
  const first = await reviewPage(db, '1', '');
  assert.equal(first.next, id(10));
  assert.equal(first.episodes.length, 9);
  await db.prepare("UPDATE episodes SET status='new' WHERE id=?").bind(id(1)).run();
  const second = await reviewPage(db, '1', first.next);
  assert.equal(second.next, null);
  assert.deepEqual(second.episodes.map(e => e.id), [id(11), id(12)]);
  await assert.rejects(reviewPage(db, '1', 'invalid cursor'), { status: 400 });
});
