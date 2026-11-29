export const normalizeText = text =>
  text.normalize('NFKC').trim().replace(/\s+/g, ' ').replace(/’/g, "'").toLowerCase();

const alphabetical = new Intl.Collator('en', { sensitivity: 'base', ignorePunctuation: true });

export async function loadExpressions(request, isCurrent) {
  const entries = new Map();
  let after = '';
  do {
    const { episodes, next } = await request('review?after=' + encodeURIComponent(after));
    if (!isCurrent()) return [];
    for (const { id, title, show_title, expressions } of episodes) {
      for (const { term, meaning_ja } of expressions) {
        const key = normalizeText(term);
        if (!entries.has(key)) entries.set(key, { term: term.trim(), meanings: new Map() });
        const meanings = entries.get(key).meanings;
        if (!meanings.has(meaning_ja)) meanings.set(meaning_ja, new Map());
        meanings.get(meaning_ja).set(id, { id, title, show_title });
      }
    }
    after = next;
  } while (after);
  return [...entries.values()].sort((a, b) => alphabetical.compare(a.term, b.term));
}
