import { liveData } from '../services/data/liveData';
import { STATIC_WAITLISTS } from '../services/data/staticDataService';
import type { WaitlistEntry } from '../types';
import { useLiveList } from './useLiveList';

interface WaitlistsState {
  waitlists: WaitlistEntry[];
  loading: boolean;
  error: Error | null;
  settled: boolean;
}

export function useWaitlists(): WaitlistsState {
  const { items, ...state } = useLiveList(liveData.waitlists, STATIC_WAITLISTS);
  return { waitlists: items, ...state };
}
