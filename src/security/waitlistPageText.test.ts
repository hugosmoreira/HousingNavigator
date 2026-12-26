// The text the waitlist checker gives to the AI. The AI must quote this text
// exactly, so damaged text means an answer that cannot be used.
import { describe, expect, it } from 'vitest';
import { decodePageEntities, waitlistPageText } from '../../supabase/functions/_shared/waitlistPageText.ts';
import { verifyEvidenceQuote } from '../../supabase/functions/_shared/checkerSecurity.ts';

describe('character codes', () => {
  it('decodes number codes, hex codes and common names', () => {
    expect(decodePageEntities('A&#160;B')).toBe('A\u00A0B');
    expect(decodePageEntities('text-align&#58;center')).toBe('text-align:center');
    expect(decodePageEntities('it&#8217;s &#x2014; ok')).toBe('it\u2019s \u2014 ok');
    expect(decodePageEntities('Tom &amp; Ann &ndash; &copy; 2026')).toBe('Tom & Ann – © 2026');
    expect(decodePageEntities('&ldquo;open&rdquo; and &lsquo;closed&rsquo;')).toBe('"open" and \'closed\'');
  });

  it('decodes each code once and leaves unknown codes alone', () => {
    expect(decodePageEntities('&amp;lt;b&amp;gt;')).toBe('&lt;b&gt;');
    expect(decodePageEntities('&madeup; &#0; &#99999999; R&D; AT&T')).toBe('&madeup; &#0; &#99999999; R&D; AT&T');
  });
});

describe('page text', () => {
  it('leaves no character code in the text', () => {
    const text = waitlistPageText('<p>Wait List for&#160;Housing&nbsp;Choice Voucher is&#160;CLOSED &#8211; call us&#33;</p>');
    expect(text).toBe('Wait List for Housing Choice Voucher is CLOSED – call us!');
    expect(text).not.toMatch(/&#?\w+;/);
  });

  it('does not split a word where only the styling changes', () => {
    expect(waitlistPageText('<h2><span style="font-size:24px">Publ</span><span style="font-size:24px">ic Notice</span></h2>'))
      .toBe('Public Notice');
    expect(waitlistPageText('<p><b>A</b>lso <i>th</i>e waitlists are <strong>CLOSED</strong></p>')).toBe('Also the waitlists are CLOSED');
    expect(waitlistPageText('<p><strong><em>Applications can not be accepted</em>.</strong> Before any list reopens</p>'))
      .toBe('Applications can not be accepted. Before any list reopens');
    expect(waitlistPageText('<p>10<sup>th</sup> Street, H<sub>2</sub>O, long<wbr>word</p>')).toBe('10th Street, H2O, longword');
  });

  it('keeps separate items apart', () => {
    // Two buttons, or a menu item and its hidden label.
    expect(waitlistPageText('<span role="button">Submit</span><span role="button">Clear</span>')).toBe('Submit Clear');
    expect(waitlistPageText('<span>Housing Authority</span><span class="hidden">Currently selected</span>'))
      .toBe('Housing Authority Currently selected');
    expect(waitlistPageText('<span>Section</span><span>8</span>')).toBe('Section 8');
    // Other tags still leave a gap, as before.
    expect(waitlistPageText('<a href="/a">Section 8</a><a href="/b">Public Housing</a>')).toBe('Section 8 Public Housing');
    expect(waitlistPageText('<table><tr><td>Open</td><td>Henry Building</td></tr><tr><td>Closed</td><td>Hill Park</td></tr></table>'))
      .toBe('Open Henry Building\nClosed Hill Park');
  });

  it('does not treat a longer tag name as a styling tag', () => {
    expect(waitlistPageText('one<section>two</section>three<button>four</button>five')).toBe('one two three four five');
  });

  it('removes invisible characters and uses normal spaces and straight quote marks', () => {
    expect(waitlistPageText('<p>Wait\u200B list\u00A0is\u00AD \uFEFFopen</p>')).toBe('Wait list is open');
    expect(waitlistPageText('<p>We\u2019re \u201Copen\u201D today</p>')).toBe('We\'re "open" today');
    expect(waitlistPageText('<p>We&rsquo;re &#8220;open&#8221; today</p>')).toBe('We\'re "open" today');
  });

  it('still drops scripts, styles, comments and pictures, and keeps lines', () => {
    const html = '<html><head><style>p{color:red}</style><script>var open = "closed";</script></head><body>'
      + '<!-- hidden note --><svg><text>icon</text></svg><noscript>Turn on JavaScript</noscript>'
      + '<h1>Waiting list</h1><p>The list is closed.</p><ul><li>Call the office</li><li>Check back</li></ul></body></html>';
    expect(waitlistPageText(html)).toBe('Waiting list\nThe list is closed.\nCall the office\nCheck back');
  });

  it('makes a clean quote findable on a page that used to be damaged', () => {
    // The shape of a real page from a document editor: codes instead of spaces, and styling inside words.
    const html = '<h2 style="text-align&#58;center;">Example Housing Authority&#160;</h2>'
      + '<h2><span style="font-size&#58;24px;">Publ</span><span style="font-size&#58;24px;">ic Notice</span></h2>'
      + '<h2><span>Wait List for&#160;</span><span>Housing Choice Voucher Program (HCV)</span></h2>'
      + '<h2><span><span>is</span>&#160;CLOSED</span></h2>'
      + '<h2><span>A</span><span>lso&#160;</span><span>th</span><span>e waitlists are CLOSED&#160;</span>for All Housing Owned Properties&#160;</h2>';
    const text = waitlistPageText(html);
    expect(text).toBe([
      'Example Housing Authority', 'Public Notice', 'Wait List for Housing Choice Voucher Program (HCV)', 'is CLOSED',
      'Also the waitlists are CLOSED for All Housing Owned Properties',
    ].join('\n'));
    expect(verifyEvidenceQuote(text, 'Also the waitlists are CLOSED for All Housing Owned Properties')).not.toBeNull();
    expect(verifyEvidenceQuote(text, 'Wait List for Housing Choice Voucher Program (HCV)\nis CLOSED')).not.toBeNull();
    // The quote check itself is as strict as before: words that are not on the page are refused.
    expect(verifyEvidenceQuote(text, 'The waitlists are OPEN for All Housing Owned Properties')).toBeNull();
    expect(verifyEvidenceQuote(text, 'Public Notice ... is CLOSED')).toBeNull();
  });
});
