import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildResourceCurationPlan,
  CURATION_HOUSEHOLD_TYPES,
  resourceHtmlToText,
  resourceNeedsCuration,
  resourceSourceUrl,
  verifiedCurationEvidence,
  type CuratableResource,
  type ResourceExtraction,
} from '../../supabase/functions/_shared/resourceCuration.ts';

function resource(overrides: Partial<CuratableResource> = {}): CuratableResource {
  return {
    id: 'resource-1',
    name: 'Community Housing Program',
    category: 'public_housing',
    description: null,
    who_qualifies: null,
    who_it_helps: [],
    website: 'https://agency.example/housing',
    source_url: null,
    source_type: null,
    last_verified: null,
    published: true,
    ...overrides,
  };
}

const pageText = [
  'Community Housing Program provides affordable apartments for low-income households.',
  'Applicants must meet the income limits listed for each property.',
  'Housing is available for individuals, families, seniors, and people with disabilities.',
].join('\n');

function extraction(overrides: Partial<ResourceExtraction> = {}): ResourceExtraction {
  return {
    identity_match: true,
    confidence: 0.92,
    identity_evidence: 'Community Housing Program',
    description: {
      value: 'Provides affordable apartments for households with low incomes.',
      evidence:
        'Community Housing Program provides affordable apartments for low-income households.',
    },
    who_qualifies: {
      value: 'Applicants must meet the income limits for the property.',
      evidence: 'Applicants must meet the income limits listed for each property.',
    },
    who_it_helps: {
      value: ['single_adult', 'family', 'senior', 'disability'],
      evidence:
        'Housing is available for individuals, families, seniors, and people with disabilities.',
    },
    ...overrides,
  };
}

describe('resource curation safety contract', () => {
  it('selects only published resources with missing core information', () => {
    expect(resourceNeedsCuration(resource())).toBe(true);
    expect(resourceNeedsCuration(resource({ published: false }))).toBe(false);
    expect(
      resourceNeedsCuration(
        resource({
          description: 'Existing description',
          who_qualifies: 'Existing eligibility',
          who_it_helps: ['family'],
          source_url: 'https://agency.example/housing',
          last_verified: '2026-08-10',
        }),
      ),
    ).toBe(false);
  });

  it('does not repeat completed records for optional tags, a missing duplicate source, or freshness alone', () => {
    expect(
      resourceNeedsCuration(
        resource({
          category: 'supportive_services',
          description: 'Existing description',
          who_qualifies: null,
          who_it_helps: [],
          website: 'https://agency.example/housing',
          source_url: null,
          last_verified: null,
        }),
      ),
    ).toBe(false);
  });

  it('accepts the official website as provenance without requiring a duplicate source URL', () => {
    expect(
      resourceNeedsCuration(
        resource({
          description: 'Affordable apartment community.',
          who_qualifies: 'Households within the published income limits.',
          who_it_helps: [],
          website: 'https://agency.example/housing',
          source_url: null,
          last_verified: null,
        }),
      ),
    ).toBe(false);
  });

  it('still requires eligibility for programs where eligibility controls access', () => {
    expect(
      resourceNeedsCuration(
        resource({
          description: 'Affordable apartment community.',
          who_qualifies: null,
          who_it_helps: [],
          source_url: 'https://agency.example/housing',
          last_verified: '2026-08-10',
        }),
      ),
    ).toBe(true);
  });

  it('fills blank fields from evidence without replacing curator-written copy', () => {
    const plan = buildResourceCurationPlan(
      resource({ description: 'Keep this description.' }),
      extraction(),
      pageText,
      'https://agency.example/housing',
      '2026-08-10',
    );

    expect(plan.patch).toMatchObject({
      who_qualifies: 'Applicants must meet the income limits for the property.',
      who_it_helps: ['single_adult', 'family', 'senior', 'disability'],
      source_url: 'https://agency.example/housing',
      source_type: 'agency_website',
      last_verified: '2026-08-10',
    });
    expect(plan.patch).not.toHaveProperty('description');
    expect(plan.proposedFields).toHaveProperty('description');
  });

  it('rejects low confidence or invented evidence', () => {
    const lowConfidence = buildResourceCurationPlan(
      resource(),
      extraction({ confidence: 0.5 }),
      pageText,
      'https://agency.example/housing',
      '2026-08-10',
    );
    expect(lowConfidence.patch).toEqual({});

    const inventedEvidence = buildResourceCurationPlan(
      resource(),
      extraction({ identity_evidence: 'A sentence not present on the page' }),
      pageText,
      'https://agency.example/housing',
      '2026-08-10',
    );
    expect(inventedEvidence.patch).toEqual({});
  });

  it('drops unsupported household tags and requires evidence for each generated field', () => {
    const plan = buildResourceCurationPlan(
      resource(),
      extraction({
        description: { value: 'An unsupported description.', evidence: 'not on page' },
        who_it_helps: {
          value: ['family', 'student'],
          evidence: 'Housing is available for individuals, families, seniors, and people with disabilities.',
        },
      }),
      pageText,
      'https://agency.example/housing',
      '2026-08-10',
    );
    expect(plan.patch).not.toHaveProperty('description');
    expect(plan.patch.who_it_helps).toEqual(['family']);
  });

  it('accepts the youth and tribal groups when the page supports them', () => {
    const plan = buildResourceCurationPlan(
      resource(),
      extraction({
        who_it_helps: {
          value: ['youth', 'tribal', 'student'],
          evidence: 'Housing is available for individuals, families, seniors, and people with disabilities.',
        },
      }),
      pageText,
      'https://agency.example/housing',
      '2026-08-10',
    );
    expect(plan.patch.who_it_helps).toEqual(['youth', 'tribal']);
  });

  it('asks the extractor for the same groups that the plan accepts', () => {
    const source = readFileSync(new URL('../../supabase/functions/curate-resources/index.ts', import.meta.url), 'utf8');
    const list = /enum: \[('single_adult'[^\]]*)\]/.exec(source)?.[1] ?? '';
    expect(list.split(',').map((value) => value.trim().replace(/'/g, ''))).toEqual([...CURATION_HOUSEHOLD_TYPES]);
    expect([...CURATION_HOUSEHOLD_TYPES]).toEqual(['single_adult', 'family', 'senior', 'veteran', 'disability', 'youth', 'tribal']);
  });

  it('does not report a same-day verification date as another update', () => {
    const plan = buildResourceCurationPlan(
      resource({ last_verified: '2026-08-10' }),
      extraction(),
      pageText,
      'https://agency.example/housing',
      '2026-08-10',
    );

    expect(plan.patch).not.toHaveProperty('last_verified');
  });

  it('matches verbatim evidence across HTML entities and punctuation variants', () => {
    const page = 'SHARE House &mdash; Shelter for Single Men';
    expect(
      verifiedCurationEvidence(page, 'SHARE House — Shelter for Single Men'),
    ).toBe('SHARE House — Shelter for Single Men');
  });

  it('uses the stored source first and removes scripts from fetched HTML', () => {
    expect(
      resourceSourceUrl(
        resource({
          source_url: 'https://official.example/program',
          website: 'https://agency.example',
        }),
      ),
    ).toBe('https://official.example/program');
    expect(
      resourceHtmlToText(
        '<script>ignore me</script><h1>Useful &amp; Current</h1><p>Housing &mdash; help</p>',
      ),
    ).toBe('Useful & Current\nHousing — help');
  });
});
