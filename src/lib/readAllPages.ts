/**
 * Reads a whole list in pages, so the API's 1,000-row limit never cuts it.
 *
 * The code lives with the Edge Functions' shared modules so the browser, the
 * Node scripts and the Edge Functions all run the same helper.
 */
export { READ_PAGE_SIZE, readAllPages } from '../../supabase/functions/_shared/readAllPages.ts';
