import { describe, expect, it } from 'vitest';
import { opensNewPage, routeScope } from './routeChange';

describe('opensNewPage', () => {
  it('does nothing on the first page of a visit', () => {
    expect(opensNewPage(null, '/resources/', 'POP')).toBe(false);
    expect(opensNewPage(null, '/resources/', 'PUSH')).toBe(false);
  });

  it('resets after a link or redirect opens a different page', () => {
    expect(opensNewPage('/resources/', '/resources/rent-help--42/', 'PUSH')).toBe(true);
    expect(opensNewPage('/dashboard', '/login', 'REPLACE')).toBe(true);
    expect(opensNewPage('/waitlist/a--1/', '/waitlist/b--2/', 'PUSH')).toBe(true);
    expect(opensNewPage('/resources/rent-help--42/', '/', 'PUSH')).toBe(true);
  });

  it('leaves back and forward to the browser', () => {
    expect(opensNewPage('/resources/rent-help--42/', '/resources/', 'POP')).toBe(false);
  });

  it('ignores search, hash and trailing-slash changes on the same page', () => {
    // The router reports these with the same pathname.
    expect(opensNewPage('/resources/', '/resources/', 'PUSH')).toBe(false);
    expect(opensNewPage('/resources/', '/resources/', 'REPLACE')).toBe(false);
    expect(opensNewPage('/map', '/map/', 'PUSH')).toBe(false);
  });

  it('treats the directory and its service pages as one page, so filters keep focus', () => {
    expect(opensNewPage('/housing-help/multnomah-county/rent-assistance/', '/resources/', 'REPLACE')).toBe(false);
    expect(opensNewPage('/housing-help/multnomah-county/rent-assistance/', '/resources/', 'PUSH')).toBe(false);
    // A listing opened from a service page is still a new page.
    expect(opensNewPage('/housing-help/multnomah-county/rent-assistance/', '/resources/rent-help--42/', 'PUSH')).toBe(true);
    expect(opensNewPage('/', '/housing-help/multnomah-county/rent-assistance/', 'PUSH')).toBe(true);
  });

  it('treats a county page and the Oregon index as pages of their own', () => {
    expect(opensNewPage('/housing-help/baker-county/', '/resources/', 'PUSH')).toBe(true);
    expect(opensNewPage('/resources/', '/housing-help/baker-county/', 'PUSH')).toBe(true);
    expect(opensNewPage('/housing-help/baker-county/', '/housing-help/union-county/', 'PUSH')).toBe(true);
    expect(opensNewPage('/housing-help/oregon/', '/housing-help/baker-county/', 'PUSH')).toBe(true);
    expect(opensNewPage('/housing-help/multnomah-county/', '/housing-help/multnomah-county/rent-assistance/', 'PUSH')).toBe(true);
    expect(opensNewPage('/housing-help/baker-county', '/housing-help/baker-county/', 'PUSH')).toBe(false);
  });

  it('leaves admin screens alone', () => {
    expect(opensNewPage('/admin/waitlists/new', '/admin/waitlists/7/edit', 'REPLACE')).toBe(false);
    expect(opensNewPage('/login', '/admin', 'REPLACE')).toBe(false);
    expect(opensNewPage('/admin/login', '/login', 'PUSH')).toBe(true);
  });
});

describe('routeScope', () => {
  it('drops trailing slashes and keeps the home page', () => {
    expect(routeScope('/')).toBe('/');
    expect(routeScope('/waitlist/')).toBe('/waitlist');
  });
});
