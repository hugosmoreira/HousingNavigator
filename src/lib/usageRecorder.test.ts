import { describe, expect, it, vi } from 'vitest';
import { createUsageRecorder, usageClickKind, usageIsOff, watchUsageClicks } from './usageRecorder';

function recorder(overrides: Partial<Parameters<typeof createUsageRecorder>[0]> = {}) {
  const send = vi.fn(async (_url: string, _init: RequestInit) => undefined);
  const record = createUsageRecorder({
    url: 'https://database.example/', key: 'public-key', isOff: () => false, send, ...overrides,
  });
  const bodies = () => send.mock.calls.map(([, init]) => JSON.parse(String(init.body)));
  return { record, send, bodies };
}

describe('usage counts: what is sent', () => {
  it('sends one small request to the count function, with the public key only', () => {
    const { record, send } = recorder();
    record('listing_view', { kind: 'waitlist', subject: 'wl-1' });
    expect(send).toHaveBeenCalledOnce();
    const [url, init] = send.mock.calls[0];
    expect(url).toBe('https://database.example/rest/v1/rpc/record_usage');
    expect(init).toMatchObject({
      method: 'POST', keepalive: true,
      headers: { apikey: 'public-key', authorization: 'Bearer public-key', 'content-type': 'application/json' },
    });
    expect(JSON.parse(String(init.body))).toEqual({
      p_event: 'listing_view', p_kind: 'waitlist', p_subject: 'wl-1', p_state: null, p_county: null,
    });
  });

  it('sends nothing about the visitor: only the five named values', () => {
    const { record, bodies } = recorder();
    record('page_view', { subject: 'housing_help_baker_all', state: 'OR', county: 'Baker' });
    record('county_filter', { kind: 'resources', state: 'OR', county: 'Lane' });
    for (const body of bodies()) {
      expect(Object.keys(body).sort()).toEqual(['p_county', 'p_event', 'p_kind', 'p_state', 'p_subject']);
    }
  });

  it('counts a thing once per page load', () => {
    const { record, send } = recorder();
    record('page_view', { subject: 'home' });
    record('page_view', { subject: 'home' });
    record('phone_click', { kind: 'resource', subject: 'r1' });
    record('phone_click', { kind: 'resource', subject: 'r1' });
    record('phone_click', { kind: 'resource', subject: 'r2' });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('sends nothing without the database settings, or when counting is off', () => {
    for (const options of [{ url: null }, { key: '' }, { isOff: () => true }]) {
      const { record, send } = recorder(options);
      record('page_view', { subject: 'home' });
      expect(send).not.toHaveBeenCalled();
    }
  });

  it('never throws, also when the request fails or cannot start', () => {
    const failing = recorder({ send: vi.fn(async () => { throw new Error('offline'); }) });
    expect(() => failing.record('page_view', { subject: 'home' })).not.toThrow();
    const broken = recorder({ send: vi.fn(() => { throw new Error('no fetch'); }) });
    expect(() => broken.record('page_view', { subject: 'home' })).not.toThrow();
  });

});

describe('usage counts: who is not counted', () => {
  const browser = (flags: Record<string, unknown>) => flags as unknown as Navigator;
  it('skips Do Not Track, Global Privacy Control and automated browsers', () => {
    expect(usageIsOff(browser({}))).toBe(false);
    expect(usageIsOff(browser({ doNotTrack: '0' }))).toBe(false);
    expect(usageIsOff(browser({ doNotTrack: '1' }))).toBe(true);
    expect(usageIsOff(browser({ doNotTrack: 'yes' }))).toBe(true);
    expect(usageIsOff(browser({ msDoNotTrack: '1' }))).toBe(true);
    expect(usageIsOff(browser({ globalPrivacyControl: true }))).toBe(true);
    expect(usageIsOff(browser({ webdriver: true }))).toBe(true);
    expect(usageIsOff(null as unknown as Navigator)).toBe(true);
  });
});

describe('usage counts: clicks inside a listing', () => {
  it('tells a phone call, a provider website and everything else apart', () => {
    const site = 'housingnavigator.us';
    expect(usageClickKind('tel:+15035550100', site)).toBe('phone_click');
    expect(usageClickKind('https://provider.example/apply', site)).toBe('website_click');
    expect(usageClickKind('http://provider.example', site)).toBe('website_click');
    // Not a visit to the provider: this site, maps, email, and broken links.
    expect(usageClickKind('/waitlist/example/', site)).toBeNull();
    expect(usageClickKind('https://housingnavigator.us/resources/', site)).toBeNull();
    expect(usageClickKind('https://www.google.com/maps/search/?api=1&query=x', site)).toBeNull();
    expect(usageClickKind('https://maps.apple.com/?q=x', site)).toBeNull();
    expect(usageClickKind('mailto:office@provider.example', site)).toBeNull();
    expect(usageClickKind('https://', site)).toBeNull();
    expect(usageClickKind(null, site)).toBeNull();
  });

  function page() {
    let listener: ((event: { target: unknown }) => void) | null = null;
    const root = {
      addEventListener: vi.fn((_type: 'click', next: (event: { target: unknown }) => void) => { listener = next; }),
      removeEventListener: vi.fn(),
    };
    const holder = { getAttribute: (name: string) => ({ 'data-usage-kind': 'resource', 'data-usage-id': 'r1' } as Record<string, string>)[name] ?? null };
    const link = (href: string, inListing = true) => ({
      getAttribute: (name: string) => (name === 'href' ? href : null),
      closest: (selector: string) => (selector === '[data-usage-id]' && inListing ? holder : null),
    });
    const click = (target: ReturnType<typeof link> | null) =>
      listener?.({ target: target ? { closest: (selector: string) => (selector === 'a[href]' ? target : null) } : { closest: () => null } });
    return { root, link, click };
  }

  it('counts a phone tap and a website click for the listing that holds the link', () => {
    const calls: unknown[][] = [];
    const { root, link, click } = page();
    const stop = watchUsageClicks(root, 'housingnavigator.us', (...args) => { calls.push(args); });
    click(link('tel:+15035550100'));
    click(link('https://provider.example/'));
    click(link('/resources/example/'));           // a link inside this site
    click(link('https://provider.example/', false)); // a link outside any listing
    click(null);                                   // a click on plain text
    stop();
    expect(calls).toEqual([
      ['phone_click', { kind: 'resource', subject: 'r1' }],
      ['website_click', { kind: 'resource', subject: 'r1' }],
    ]);
    expect(root.addEventListener).toHaveBeenCalledWith('click', expect.any(Function), true);
    expect(root.removeEventListener).toHaveBeenCalledWith('click', expect.any(Function), true);
  });
});
