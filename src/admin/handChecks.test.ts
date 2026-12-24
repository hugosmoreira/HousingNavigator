import { describe, expect, it } from 'vitest';
import { handCheckResultMessage } from './handChecks';

describe('check by hand messages', () => {
  it('says what happened in plain words', () => {
    expect(handCheckResultMessage('checked', 'Example Housing')).toBe('Example Housing: the date is now today.');
    expect(handCheckResultMessage('pending_review', 'Example Housing')).toBe('Example Housing: a change is waiting for review. Review it first.');
    expect(handCheckResultMessage('not_listed', 'Example Housing')).toBe('Example Housing: this listing no longer needs a check by hand.');
    expect(handCheckResultMessage('not_found', 'Example Housing')).toBe('Example Housing: the listing was not found.');
  });

  it('never calls a listing "verified"', () => {
    for (const result of ['checked', 'pending_review', 'not_listed', 'not_found'] as const) {
      expect(handCheckResultMessage(result, 'x')).not.toMatch(/verif/i);
    }
  });
});
