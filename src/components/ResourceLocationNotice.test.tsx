import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ResourceLocationNotice from './ResourceLocationNotice';
import { resourceSearchContext } from '../utils/resourceSearchLocation';
import type { ServiceArea } from '../types';

const render = (query: string, override?: ServiceArea | null) => renderToStaticMarkup(
  <ResourceLocationNotice context={resourceSearchContext(query, override)} onSelect={() => {}} onUseQuery={() => {}} />,
);

describe('visible location feedback', () => {
  it('announces the applied county without a duplicate visible location control', () => {
    const html = render('rent in Spokane');
    expect(html).toContain('Spokane County, WA, including statewide services');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('class="sr-only"');
    expect(html).not.toContain('Change area');
    expect(html).not.toContain('<a ');
  });
  it('provides separately labeled state choices for shared county names', () => {
    const html = render('rent in Benton County');
    expect(html).toContain('Benton County, OR</button>');
    expect(html).toContain('Benton County, WA</button>');
    expect(html).toContain('Which area did you mean');
    expect(html).not.toContain('Searching services covering');
  });
  it('clearly announces manual overrides, including intentionally unfiltered results', () => {
    const html = render('rent in Spokane', null);
    expect(html).toContain('Searching across Oregon and Washington');
    expect(html).toContain('Your selected area is used instead of');
    expect(html).toContain('Use location from search');
  });
  it('does not report an unrecognized location as having no services', () => {
    const html = render('rent in Boston');
    expect(html).toContain('this search covers all areas');
    expect(html).toContain('Choose an area above');
    expect(html).not.toContain('class="sr-only"');
    expect(html).not.toContain('No resources');
    expect(html).not.toContain('<button');
  });
  it('names every county of a city that crosses a county line and offers each one', () => {
    const html = render('rent help in Salem');
    expect(html).toContain('Searching services covering Marion and Polk counties, OR, including statewide services.');
    expect(html).toContain('Marion County, OR</button>');
    expect(html).toContain('Polk County, OR</button>');
    expect(html).not.toContain('Which area did you mean');
    expect(html).not.toContain('class="sr-only"');
    const narrowed = render('rent help in Salem', { state: 'OR', county: 'Polk' });
    expect(narrowed).toContain('Searching services covering Polk County, OR');
    expect(narrowed).toContain('class="sr-only"');
    expect(narrowed).not.toContain('<button');
  });
  it('announces a recognized city the same way as before, without visible clutter', () => {
    const html = render('rent help Medford');
    expect(html).toContain('Searching services covering Jackson County, OR, including statewide services.');
    expect(html).toContain('class="sr-only"');
    expect(html).not.toContain('<button');
  });
  it('offers, but does not apply, a typo fix or an everyday-word town', () => {
    for (const [query, label] of [['rent in Spokne', 'Spokane County, WA'], ['rent help Bend', 'Deschutes County, OR']]) {
      const html = render(query);
      expect(html).toContain('Showing results from all of Oregon and Washington');
      expect(html).toContain(`${label}</button>`);
      expect(html).not.toContain('class="sr-only"');
    }
  });
  it('keeps every choice at least 44px tall for touch', () => {
    expect(render('Redmond').match(/<button[^>]*class="min-h-11 /g)).toHaveLength(2);
  });
  it('keeps arbitrary query text escaped', () => {
    const html = render('rent in <script>alert(1)</script>');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });
  it('does not add visual guidance before the visitor starts searching', () => {
    const html = render('');
    expect(html).toContain('class="sr-only"');
    expect(html).not.toContain('<button');
  });
  it('does not ask again after the visitor confirms a suggested or ambiguous area', () => {
    for (const query of ['rent in Spokne', 'rent in Benton County']) {
      const choice = resourceSearchContext(query).choices[0];
      const html = render(query, choice);
      expect(html).toContain('class="sr-only"');
      expect(html).not.toContain('Use location from search');
    }
  });
});
