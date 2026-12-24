import { describe, expect, it } from 'vitest';
import { formatProviderLocation } from './providerLocation';

describe('formatProviderLocation', () => {
  it('shows only the address when it already names the city and state', () => {
    expect(formatProviderLocation({
      address: '2051 Kaen Road, Oregon City, OR 97045', city: 'Oregon City', state: 'OR',
    })).toBe('2051 Kaen Road, Oregon City, OR 97045');
    expect(formatProviderLocation({
      address: '1115 W 13th Street, Vancouver, WA', city: 'Vancouver', state: 'WA',
    })).toBe('1115 W 13th Street, Vancouver, WA');
  });

  it('matches the city without regard to letter case', () => {
    expect(formatProviderLocation({
      address: '91 C STREET, WASHOUGAL, WA 98671', city: 'Washougal', state: 'WA',
    })).toBe('91 C STREET, WASHOUGAL, WA 98671');
  });

  it('keeps the state when the address names the city but not the state', () => {
    expect(formatProviderLocation({ address: '2500 Main St, Vancouver', city: 'Vancouver', state: 'WA' }))
      .toBe('2500 Main St, Vancouver · WA');
    // "or" as a word is not the Oregon state code.
    expect(formatProviderLocation({ address: 'Room 4 or 5, 12 Elm St, Salem', city: 'Salem', state: 'OR' }))
      .toBe('Room 4 or 5, 12 Elm St, Salem · OR');
  });

  it('keeps the city and state when the address names a different place', () => {
    expect(formatProviderLocation({
      address: '11607 NE 87th Avenue, Vancouver, WA 98662', city: 'Clark County', state: 'WA',
    })).toBe('11607 NE 87th Avenue, Vancouver, WA 98662 · Clark County · WA');
  });

  it('does not treat part of a longer word as the city', () => {
    expect(formatProviderLocation({ address: '10 Salemtown Way', city: 'Salem', state: 'OR' }))
      .toBe('10 Salemtown Way · Salem · OR');
  });

  it('does not change records with no address', () => {
    expect(formatProviderLocation({ city: 'Vancouver', state: 'WA' })).toBe('Vancouver · WA');
    expect(formatProviderLocation({ address: '', city: 'Vancouver', state: 'WA' })).toBe('Vancouver · WA');
    expect(formatProviderLocation({ state: 'OR' })).toBe('OR');
    expect(formatProviderLocation({ address: null, city: null, state: null })).toBe('');
    expect(formatProviderLocation({})).toBe('');
  });

  it('does not change a confidential address', () => {
    expect(formatProviderLocation({ address: 'Confidential', city: 'Portland', state: 'OR' }))
      .toBe('Confidential · Portland · OR');
  });

  it('still drops an exact repeated value', () => {
    expect(formatProviderLocation({ address: 'Portland', city: 'Portland', state: 'OR' })).toBe('Portland · OR');
  });
});
