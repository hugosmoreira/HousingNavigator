import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const services = vi.hoisted(() => ({ saveResource: vi.fn(), unsaveResource: vi.fn() }));
vi.mock('../services/userData', () => ({
  followWaitlist: vi.fn(), listSavedResources: vi.fn(async () => []), listWaitlistAlerts: vi.fn(async () => []),
  saveResource: services.saveResource, unfollowWaitlist: vi.fn(), unsaveResource: services.unsaveResource,
  updateWaitlistAlertPrefs: vi.fn(),
}));
vi.mock('./PublicAuthContext', () => ({
  usePublicAuth: () => ({ session: { user: { id: 'signed-in-user' } }, isAuthed: true }),
}));
vi.mock('./AuthPromptContext', () => ({ useAuthPrompt: () => ({ promptToSignIn: vi.fn() }) }));

import { SAVE_UNAVAILABLE_MESSAGE, UserDataProvider, useUserData } from './UserDataContext';

function toggleFromProvider(): (id: string) => Promise<void> {
  let toggle: ((id: string) => Promise<void>) | undefined;
  function Capture() {
    toggle = useUserData().toggleResource;
    return null;
  }
  renderToStaticMarkup(<UserDataProvider><Capture /></UserDataProvider>);
  if (!toggle) throw new Error('UserDataProvider did not render its children.');
  return toggle;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('saving a listing that has no database id', () => {
  it('tells the visitor in plain words and never names setup details', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const toggle = toggleFromProvider();

    await expect(toggle('bundled-catalog-id')).rejects.toThrow(SAVE_UNAVAILABLE_MESSAGE);
    expect(SAVE_UNAVAILABLE_MESSAGE).toBe('Saving is not available right now. Please try again later.');
    expect(SAVE_UNAVAILABLE_MESSAGE).not.toMatch(/supabase|VITE_|database|catalog|admin|seed/i);
    expect(services.saveResource).not.toHaveBeenCalled();
    expect(services.unsaveResource).not.toHaveBeenCalled();
    // The developer explanation goes to the dev console only.
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('VITE_USE_SUPABASE'));
  });
});
