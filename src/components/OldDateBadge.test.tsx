import { readFileSync } from 'node:fs';
import { renderToStaticMarkup, renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import AffordablePropertyCard from './AffordablePropertyCard';
import OldDateBadge from './OldDateBadge';
import ResourceDetailView from './ResourceDetailView';
import { siteDay } from '../lib/listingAge';
import type { AffordableProperty, Program } from '../types';

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('old date badge', () => {
  it('shows a plain note with a hidden icon next to an old date', () => {
    const html = renderToStaticMarkup(<OldDateBadge kind="resource" date="2020-01-15" />);
    expect(html).toContain('Checked over 90 days ago. Call to confirm.');
    // The words carry the meaning. The icon is decoration only.
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
    expect(html).not.toMatch(/role=|aria-label|title=/);
    expect(html).toContain('text-amber-900');
    expect(html).toContain('bg-amber-50');
  });

  it('uses the shorter limit for a waitlist', () => {
    expect(renderToStaticMarkup(<OldDateBadge kind="waitlist" date="2020-01-15" />))
      .toContain('Checked over 30 days ago. Call to confirm.');
  });

  it('renders nothing for a recent or missing date', () => {
    for (const date of [siteDay(), '', null, undefined, 'unknown']) {
      expect(renderToStaticMarkup(<OldDateBadge kind="waitlist" date={date} />)).toBe('');
    }
  });

  it('keeps extra classes from the caller', () => {
    expect(renderToStaticMarkup(<OldDateBadge kind="property" date="2020-01-15" className="ml-7" />)).toContain('ml-7');
  });

  it('is part of the server HTML, so a prerendered page shows it without scripts', () => {
    expect(renderToString(<OldDateBadge kind="resource" date="2020-01-15" />)).toContain('Call to confirm.');
  });

  it('counts from the build day on the server and in the first browser render', () => {
    // Both bundles get the same constant, so hydration finds the same badge.
    const component = source('./OldDateBadge.tsx');
    expect(component).toContain('useSyncExternalStore(subscribe, today, buildDay)');
    expect(component).toContain("typeof __BUILD_DAY__ === 'string' ? __BUILD_DAY__ : siteDay()");
    const config = source('../../vite.config.ts');
    expect(config).toContain('__BUILD_DAY__: JSON.stringify(buildDay())');
    expect(config).toContain("src/data/catalog.json')).mtime");
  });

  it('sits next to the date on a resource page and keeps the existing label', () => {
    const program: Program = {
      id: 'p', program_name: 'Example program', county: 'Lane', state: 'OR', category: 'rental_assistance',
      directory_category: 'rent_assistance', who_it_helps: ['veteran'], application_method: 'phone',
      referral_required: false, phone: '', website: '', status: 'unknown', status_confidence: 'low',
      priority_score: 0, notes: '', last_verified: '2020-01-15',
    };
    const page = (value: Program) => renderToStaticMarkup(<MemoryRouter><ResourceDetailView program={value} /></MemoryRouter>);
    const html = page(program);
    expect(html).toContain('Last verified January 15, 2020');
    expect(html.match(/Checked over 90 days ago\. Call to confirm\./g)).toHaveLength(1);
    expect(html).toContain('For veterans');
    expect(page({ ...program, last_verified: siteDay() })).not.toContain('Call to confirm.');
    expect(page({ ...program, last_verified: '' })).not.toContain('Call to confirm.');
  });

  it('uses 30 days on a property card that shows a waitlist date, else 90 days', () => {
    const property: AffordableProperty = {
      id: 'a', name: 'Example Apartments', property_type: 'affordable_apartments', city: 'Eugene', county: 'Lane',
      state: 'OR', ami_levels: [60], bedroom_types: ['1'], audiences: ['general'], last_verified: '2020-01-15',
      priority_score: 0,
    };
    const card = (value: AffordableProperty) => renderToStaticMarkup(<MemoryRouter><AffordablePropertyCard property={value} /></MemoryRouter>);
    expect(card(property)).toContain('Checked over 90 days ago. Call to confirm.');
    expect(card({ ...property, waitlist_last_checked: '2020-02-01' })).toContain('Checked over 30 days ago. Call to confirm.');
    expect(card({ ...property, waitlist_last_checked: siteDay() })).not.toContain('Call to confirm.');
  });

  it.each([
    ['./DirectoryCardView.tsx', 'kind="resource" date={program.last_verified}'],
    ['./ResourceDetailView.tsx', 'kind="resource" date={program.last_verified}'],
    ['./AffordablePropertyCard.tsx', '{...propertyCheckedDate(property)}'],
    ['../pages/AffordablePropertyDetail.tsx', 'kind="property" date={property.last_verified}'],
    ['../pages/AffordablePropertyDetail.tsx', 'kind="waitlist" date={property.waitlist_last_checked}'],
    ['../pages/Waitlist.tsx', 'kind="waitlist" date={wl.last_checked}'],
    ['../pages/WaitlistDetail.tsx', 'kind="waitlist" date={waitlist.last_checked}'],
    ['../map/PropertyDetails.tsx', '{...propertyCheckedDate(property)}'],
  ])('%s shows the badge with the right limit', (file, usage) => {
    expect(source(file)).toContain('<OldDateBadge ' + usage);
  });
});
