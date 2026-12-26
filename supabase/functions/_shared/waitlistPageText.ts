// Turn a provider's HTML page into the text the waitlist checker reads.
// Pure: no network, no database.
//
// The AI must give an exact quote from this text. The checker does not use an
// answer whose quote is not found in it. So this text has to read the way the
// page reads to a person:
//   * Character codes such as "&#160;" and "&rsquo;" become the characters.
//   * A tag that only styles words (a span, bold, a font) leaves no gap.
//     "Publ<span>ic</span>" is "Public", not "Publ ic". A browser shows it the
//     same way. One exception keeps menu items apart: where one styled piece
//     ends, the next begins, and the next starts with a capital letter or a
//     number ("Submit</span><span>Clear"), a space is kept.
//   * Invisible characters are removed. Odd spaces become normal spaces, and
//     curly quote marks become straight ones.
//
// When this clean-up changes, increase WAITLIST_PAGE_POLICY_VERSION in
// waitlistPageReuse.ts so stored page confirmations are read again.

/** Tags that style words inside a line. A browser puts no space where they start or end. */
const TEXT_LEVEL_TAGS =
  'span|b|strong|em|i|u|font|sup|sub|small|big|mark|abbr|s|strike|del|ins|wbr';
const TEXT_LEVEL_TAG = `</?(?:${TEXT_LEVEL_TAGS})(?:\\s[^>]*)?/?>`;
const IS_TEXT_LEVEL_TAG = new RegExp(`^${TEXT_LEVEL_TAG}$`, 'i');
const TEXT_LEVEL_TAG_RUN = new RegExp(`(?:${TEXT_LEVEL_TAG})+`, 'gi');

/** Remove tags that style words. Keep one space between two styled pieces that look like separate items. */
function removeTextLevelTags(html: string): string {
  return html.replace(TEXT_LEVEL_TAG_RUN, (run: string, offset: number, whole: string) => {
    const before = whole[offset - 1] ?? '';
    const after = whole[offset + run.length] ?? '';
    const oneEndsAndNextBegins = /<\/[^>]*><[^/]/.test(run);
    return oneEndsAndNextBegins && /[\p{L}\p{N}]/u.test(before) && /[\p{Lu}\p{N}]/u.test(after) ? ' ' : '';
  });
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  lsquo: "'", rsquo: "'", sbquo: "'", ldquo: '"', rdquo: '"', bdquo: '"',
  ndash: '–', mdash: '—', hellip: '...', bull: '•', middot: '·',
  copy: '©', reg: '®', trade: '™', times: '×', deg: '°', sect: '§',
  frac12: '1/2', frac14: '1/4', frac34: '3/4',
  ensp: ' ', emsp: ' ', thinsp: ' ', shy: '', zwnj: '', zwj: '',
};

/** Decode "&#160;", "&#xA0;" and the named codes above. Each code is decoded once. */
export function decodePageEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z][a-z0-9]{1,9});/gi, (entity, key: string) => {
    const name = key.toLowerCase();
    if (name.startsWith('#')) {
      const hexadecimal = name.startsWith('#x');
      const codePoint = Number.parseInt(name.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10);
      if (Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
        return String.fromCodePoint(codePoint);
      }
      return entity;
    }
    return Object.hasOwn(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name] : entity;
  });
}

/** Dependency-free HTML to text for the edge runtime. */
export function waitlistPageText(html: string): string {
  const onlyTextLevelTagsLeft = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, (tag: string) => (IS_TEXT_LEVEL_TAG.test(tag) ? tag : ' '));

  return decodePageEntities(removeTextLevelTags(onlyTextLevelTagsLeft))
    // Invisible characters: zero-width spaces and joiners, soft hyphen, byte order mark.
    .replace(/[\u200B-\u200D\u2060\u00AD\uFEFF]/g, '')
    // Spaces that are not the normal space. Line breaks stay.
    .replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}
