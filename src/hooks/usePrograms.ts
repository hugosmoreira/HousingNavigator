import { liveData } from '../services/data/liveData';
import { STATIC_PROGRAMS } from '../services/data/staticDataService';
import type { Program } from '../types';
import { useLiveList } from './useLiveList';

interface ProgramsState {
  programs: Program[];
  loading: boolean;
  error: Error | null;
  settled: boolean;
}

export function usePrograms(): ProgramsState {
  const { items, ...state } = useLiveList(liveData.programs, STATIC_PROGRAMS);
  return { programs: items, ...state };
}
