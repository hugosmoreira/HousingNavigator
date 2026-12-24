import { createCachedLoader } from './cachedLoader';
import { dataService } from './index';

/** Shared by every hook instance, so each table is requested once per minute at most. */
export const liveData = {
  programs: createCachedLoader(() => dataService.getPrograms()),
  waitlists: createCachedLoader(() => dataService.getWaitlists()),
  affordableProperties: createCachedLoader(() => dataService.getAffordableProperties()),
};
