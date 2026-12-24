import { describe, expect, it } from 'vitest';
import { BUILD_INFO_PATH, createBuildInfo, parseBuildInfo } from './buildInfo.mjs';

const counts = { resources: 191, waitlists: 67, properties: 13 };
const sha = '014fe1de99c049d35b9cc431234180ef8d96d556';

describe('build info', () => {
  it('is served from the site root', () => {
    expect(BUILD_INFO_PATH).toBe('/build-info.json');
  });

  it('has exactly the agreed shape', () => {
    const info = createBuildInfo({ counts, commit: sha, now: new Date('2026-12-24T08:00:00.000Z') });

    expect(info).toEqual({ builtAt: '2026-12-24T08:00:00.000Z', commit: sha, counts });
    expect(JSON.stringify(info)).toBe(
      `{"builtAt":"2026-12-24T08:00:00.000Z","commit":"${sha}","counts":{"resources":191,"waitlists":67,"properties":13}}`,
    );
  });

  it('records no commit for a local build', () => {
    expect(createBuildInfo({ counts }).commit).toBeNull();
    expect(createBuildInfo({ counts, commit: '' }).commit).toBeNull();
    expect(createBuildInfo({ counts, commit: 'local' }).commit).toBeNull();
    expect(createBuildInfo({ counts, commit: ` ${sha}\n` }).commit).toBe(sha);
  });

  it('keeps only the three counts and refuses a missing or broken one', () => {
    expect(createBuildInfo({ counts: { ...counts, extra: 5 } }).counts).toEqual(counts);
    expect(() => createBuildInfo({ counts: { ...counts, waitlists: undefined } })).toThrow(
      'Build info needs a whole number of waitlists.',
    );
    expect(() => createBuildInfo({ counts: { ...counts, properties: -1 } })).toThrow(
      'Build info needs a whole number of properties.',
    );
  });

  it('reads back what a build wrote', () => {
    const info = createBuildInfo({ counts, commit: sha });

    expect(parseBuildInfo(JSON.parse(JSON.stringify(info)))).toEqual(info);
    expect(parseBuildInfo({ ...info, commit: null }).commit).toBeNull();
  });

  it('explains in plain words what is wrong with a bad file', () => {
    const info = createBuildInfo({ counts, commit: sha });

    expect(() => parseBuildInfo(null)).toThrow('build-info.json is not in the expected format.');
    expect(() => parseBuildInfo([])).toThrow('build-info.json is not in the expected format.');
    expect(() => parseBuildInfo({ ...info, builtAt: 'yesterday' })).toThrow(
      'build-info.json has no valid build time.',
    );
    expect(() => parseBuildInfo({ ...info, commit: 'main' })).toThrow(
      'build-info.json has an invalid commit.',
    );
    expect(() => parseBuildInfo({ ...info, counts: { resources: 1, waitlists: 2 } })).toThrow(
      'build-info.json has no valid listing counts.',
    );
  });
});
