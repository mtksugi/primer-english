import { highlightedLimit } from '../web/vocabulary.js';

export function plainText(raw) {
  return String(raw ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:#(x?[0-9a-f]+)|([a-z]+));/gi, (match, num, name) => {
      if (!num)
        return (
          { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[
            name
          ] ?? match
        );
      const point = Number.parseInt(
        num.replace(/^x/i, ''),
        num[0].toLowerCase() === 'x' ? 16 : 10,
      );
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

// Keep only expressions a listener can hear in the linked segment. Applying this
// on read also upgrades primers cached before the source check was introduced.
export function audibleExpressions(items, segments) {
  return items.filter(({ term, example_en, start_sec }) => {
    if (!term?.trim() || !example_en?.trim()) return false;
    const phrase = new RegExp('(?<![\\p{L}\\p{N}])' + RegExp.escape(term.trim()) + '(?![\\p{L}\\p{N}])', 'iu');
    const example = example_en.toLowerCase();
    return phrase.test(example_en) && segments.some(s => s.start === start_sec && s.text.toLowerCase().includes(example));
  });
}

export const AUDIBLE_SOURCES_SQL = `(SELECT json_group_array(json(seg.value)) FROM json_each(p.segments) seg
  WHERE seg.value->>'$.start' IN
    (SELECT word.value->>'$.start_sec' FROM json_each(p.primer,'$.vocabulary') word)
)`;

export function highlightedExpressions(vocabularyJson, sourcesJson) {
  return audibleExpressions(
    JSON.parse(vocabularyJson) ?? [],
    JSON.parse(sourcesJson) ?? [],
  ).slice(0, highlightedLimit);
}
