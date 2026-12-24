import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ShowMore from '../components/ShowMore';
import { PAGE_SIZE, shownCount, useShowMore } from './useShowMore';

const ready = vi.hoisted(() => ({ client: true }));
vi.mock('./useClientReady', () => ({ useClientReady: () => ready.client }));
beforeEach(() => { ready.client = true; });

describe('how many cards are shown', () => {
  it('starts at 20, or at the total when there are fewer', () => {
    expect(PAGE_SIZE).toBe(20);
    expect(shownCount(null, 'list', 191)).toBe(20);
    expect(shownCount(undefined, 'list', 7)).toBe(7);
    expect(shownCount({}, 'list', 0)).toBe(0);
  });
  it('keeps a saved count for the same list and never passes the total', () => {
    expect(shownCount({ shown: { key: 'list', count: 60 } }, 'list', 191)).toBe(60);
    expect(shownCount({ shown: { key: 'list', count: 200 } }, 'list', 191)).toBe(191);
  });
  it('starts over when the search, filters or sort changed', () => {
    expect(shownCount({ shown: { key: 'old', count: 60 } }, 'new', 191)).toBe(20);
  });
  it.each([{ shown: 60 }, { shown: { key: 'list' } }, { shown: { key: 'list', count: '60' } }, { shown: { key: 'list', count: 5 } },
    { shown: { key: 'list', count: 30.5 } }, { shown: { key: 'list', count: -1 } }, 'text', 5])('ignores malformed history state %j', saved => {
    expect(shownCount(saved, 'list', 191)).toBe(20);
  });
});

function Probe({ total, listKey }: { total: number; listKey: string }) {
  const { count, showMore } = useShowMore<HTMLDivElement>(total, listKey);
  return <ShowMore shown={count} total={total} onShowMore={showMore} />;
}
function render(total: number, state?: unknown, listKey = 'list') {
  return renderToStaticMarkup(<MemoryRouter initialEntries={[{ pathname: '/', state }]}><Probe total={total} listKey={listKey} /></MemoryRouter>);
}

describe('show more control', () => {
  it('says how many are shown and offers the next 20', () => {
    const html = render(191);
    expect(html).toContain('Showing 20 of 191');
    expect(html).toContain('>Show 20 more</button>');
  });
  it('offers only what is left', () => {
    const html = render(67, { shown: { key: 'list', count: 60 } });
    expect(html).toContain('Showing 60 of 67');
    expect(html).toContain('>Show 7 more</button>');
  });
  it('drops the button once everything is shown and stays out of the way for a short list', () => {
    const all = render(67, { shown: { key: 'list', count: 80 } });
    expect(all).toContain('Showing 67 of 67');
    expect(all).not.toContain('<button');
    expect(render(20)).toBe('');
    expect(render(3)).toBe('');
  });
  it('is a full-width, 48px-tall button on phones', () => {
    expect(render(191)).toMatch(/<button type="button" class="w-full sm:w-auto min-h-12 /);
  });
  it('matches the prerendered first 20 while hydrating, whatever the history state says', () => {
    ready.client = false;
    expect(render(191, { shown: { key: 'list', count: 60 } })).toBe(render(191));
    expect(render(191)).toContain('Showing 20 of 191');
  });
});
