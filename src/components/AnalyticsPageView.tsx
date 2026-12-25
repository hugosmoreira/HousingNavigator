import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import {
  analyticsPageForPath,
  capturePublicPageView,
} from '../lib/analytics';
import { findCountyPage } from '../data/countyPages';
import { scheduleIdleWork } from '../lib/scheduleIdleWork';
import { recordPageView, watchUsageClicks } from '../lib/usage';

export default function AnalyticsPageView() {
  const { pathname } = useLocation();
  const lastPage = useRef<string | null>(null);

  useEffect(() => {
    const page = analyticsPageForPath(pathname);
    if (!page || lastPage.current === pathname) return;
    lastPage.current = pathname;
    return scheduleIdleWork(() => {
      capturePublicPageView(page);
      // Our own daily total (migration 0036). A county page also names its county.
      recordPageView(page, findCountyPage(pathname));
    }, {
      timeout: 2_000,
      fallbackDelay: 750,
    });
  }, [pathname]);

  // Phone and website clicks inside a listing (see usageListing in lib/usage.ts).
  useEffect(() => watchUsageClicks(), []);

  return null;
}
