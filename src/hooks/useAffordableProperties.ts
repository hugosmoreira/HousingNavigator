import { liveData } from '../services/data/liveData';
import { STATIC_AFFORDABLE_PROPERTIES } from '../services/data/staticDataService';
import type { AffordableProperty } from '../types';
import { useLiveList } from './useLiveList';

interface AffordablePropertiesState {
  properties: AffordableProperty[];
  loading: boolean;
  error: Error | null;
  settled: boolean;
}

export function useAffordableProperties(): AffordablePropertiesState {
  const { items, ...state } = useLiveList(liveData.affordableProperties, STATIC_AFFORDABLE_PROPERTIES);
  return { properties: items, ...state };
}
