/**
 * Lightweight, dependency-free search over the resource catalog.
 *
 * Goals (in priority order):
 *   1. Beat 211-style brittle keyword search by understanding common
 *      housing synonyms ("section 8" === "voucher" === "hud-vash").
 *   2. Match across all the user-facing fields a person might think of:
 *      title, description, eligibility, who-it-helps, location, raw
 *      category text.
 *   3. Tolerate a single typo per long token without bringing in fuse.js
 *      or a lunr index.
 *
 * Sort order when a query is present:
 *   relevance score desc → priority_score desc → name asc
 */

import { directoryCategoryLabel } from '../data/categoryMap';
import { programServesArea, serviceAreaLabel, serviceAreasForProgram } from '../data/serviceAreas';
import { resourceServiceLabels } from '../data/resourceServiceTags';
import { resourceSearchContext } from './resourceSearchLocation';
import type { Program, ServiceArea } from '../types';

// ---------------------------------------------------------------------------
// Synonyms
// ---------------------------------------------------------------------------

/**
 * Each row is a cluster of equivalent housing terms. Any token that
 * matches one entry expands the search to every token in the cluster.
 * Multi-word entries are matched as phrases against the haystack as well
 * (so "section 8" works even if a user types it with the space).
 */
const SYNONYM_CLUSTERS: string[][] = [
  ['section', 'section 8', 'section8', 'voucher', 'vouchers', 'hcv', 'hud-vash', 'hudvash'],
  ['shelter', 'bed', 'beds', 'shelters'],
  ['rent', 'rent assistance', 'rental assistance', 'rent help', 'help with rent', 'back rent'],
  ['eviction', 'evicted', 'evict', 'notice to vacate', 'unlawful detainer', 'ud'],
  ['legal', 'lawyer', 'attorney', 'tenant rights', 'tenant law'],
  ['dv', 'domestic violence', 'abuse', 'survivor'],
  ['rapid rehousing', 'rrh', 'rapid re-housing'],
  ['outreach', 'street outreach', 'mobile team'],
  ['case management', 'case manager', 'caseworker', 'case worker', 'housing navigation', 'housing navigator', 'navigator'],
  ['veteran', 'vets', 'va', 'military'],
  ['youth', 'teen', 'teenager', 'young adult'],
  ['tribal', 'tribe', 'tribes', 'native american', 'american indian', 'alaska native', 'indigenous'],
  ['senior', 'seniors', 'elder', 'elderly', 'aging', 'older adult'],
  ['disability', 'disabled', 'ada', 'accessible'],
  ['family', 'families', 'kids', 'children', 'parent'],
  ['homeless', 'unhoused', 'unsheltered'],
  ['public housing', 'housing authority', 'vha'],
  ['211', 'two one one', 'coordinated entry', 'coordinated access', 'first call', 'cea'],
  ['portland', 'pdx', 'multnomah', 'mult'],
  ['vancouver', 'clark county', 'clark'],
  ['deposit', 'move-in', 'security deposit', 'first month'],
  ['moving', 'movers', 'moving help', 'moving truck', 'relocation'],
  ['furniture', 'furnishings', 'household goods'],
  ['utilities', 'utility', 'electricity', 'electric bill', 'heating bill'],
  ['internet', 'wifi', 'wi-fi', 'hotspot', 'broadband'],
  ['budget', 'budgeting', 'financial education', 'money management'],
  ['naloxone', 'narcan'],
];

const TOKEN_SYNONYMS = (() => {
  const map = new Map<string, Set<string>>();
  for (const cluster of SYNONYM_CLUSTERS) {
    const expanded = new Set(cluster);
    for (const term of cluster) {
      const existing = map.get(term);
      if (existing) {
        for (const e of expanded) existing.add(e);
      } else {
        map.set(term, new Set(expanded));
      }
    }
  }
  return map;
})();

// ---------------------------------------------------------------------------
// Tokenisation
// ---------------------------------------------------------------------------

const PUNCT_RE = /[^\p{L}\p{N}\s]+/gu;

/**
 * Function words and generic "I need help"-style filler that would
 * otherwise match inside long descriptions and inflate noise scores
 * (the placeholder invites "rent help in Multnomah", so "in"/"help"
 * arrive constantly). Multi-word synonym phrases are matched against the
 * whole lowered query independently, so stripping these from the token
 * list never breaks phrase matching (e.g. "rent help" still expands).
 */
const STOPWORDS = new Set<string>([
  'a', 'an', 'the', 'and', 'or', 'of', 'for', 'to', 'in', 'on', 'at', 'by',
  'with', 'from', 'near', 'about', 'as', 'is', 'are', 'am', 'be',
  'i', 'im', 'my', 'me', 'we', 'our', 'us', 'you', 'your',
  'need', 'needs', 'needed', 'want', 'wants', 'looking', 'seeking',
  'help', 'please', 'can', 'get', 'find', 'some', 'any', 'this', 'that',
]);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/\bwi[\s-]+fi\b/g, 'wifi')
    .replace(PUNCT_RE, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 0);
}

function expandQueryTokens(raw: string): { tokens: string[]; phrases: string[] } {
  const lowered = raw.trim().toLowerCase();
  const baseTokens = tokenize(lowered);
  // Drop stopwords, but if the query is ENTIRELY stopwords (e.g. a bare
  // "help") fall back to the raw tokens so the search still returns something.
  const contentTokens = baseTokens.filter((t) => !STOPWORDS.has(t));
  const effectiveTokens = contentTokens.length > 0 ? contentTokens : baseTokens;

  const expanded = new Set<string>(effectiveTokens);
  const phrases = new Set<string>();

  for (const token of effectiveTokens) {
    const synonyms = TOKEN_SYNONYMS.get(token);
    if (synonyms) {
      for (const s of synonyms) {
        if (s.includes(' ')) phrases.add(s);
        else expanded.add(s);
      }
    }
  }
  // Also try whole-query phrase matches against multi-word synonyms.
  for (const cluster of SYNONYM_CLUSTERS) {
    for (const term of cluster) {
      if (term.includes(' ') && lowered.includes(term)) {
        for (const s of cluster) {
          if (s.includes(' ')) phrases.add(s);
          else expanded.add(s);
        }
      }
    }
  }
  return { tokens: [...expanded], phrases: [...phrases] };
}

// ---------------------------------------------------------------------------
// Field weights
// ---------------------------------------------------------------------------

const FIELD_WEIGHTS = {
  name: 5,
  category: 3,
  description: 2,
  notes: 2,
  eligibility: 2,
  whoItHelps: 1.5,
  location: 1,
  rawCategory: 1.5,
  services: 3,
} as const;

interface FieldBag {
  name: string;
  category: string;
  description: string;
  notes: string;
  eligibility: string;
  whoItHelps: string;
  location: string;
  rawCategory: string;
  services: string;
}

function buildFieldBag(program: Program): FieldBag {
  const directoryLabel = program.directory_category
    ? directoryCategoryLabel(program.directory_category)
    : '';
  return {
    name: program.program_name,
    category: `${directoryLabel} ${program.category.replace(/_/g, ' ')}`,
    description: program.description ?? '',
    notes: program.notes ?? '',
    eligibility: program.eligibility_summary ?? '',
    whoItHelps: program.who_it_helps.map((h) => h.replace(/_/g, ' ')).join(' '),
    location: [
      program.city,
      program.state,
      program.county,
      program.address,
      ...serviceAreasForProgram(program).map(serviceAreaLabel),
    ]
      .filter(Boolean)
      .join(' '),
    rawCategory: program.raw_category ?? '',
    services: resourceServiceLabels(program.service_tags).join(' '),
  };
}

// ---------------------------------------------------------------------------
// Scoring helpers
// ---------------------------------------------------------------------------

/**
 * True when `a` and `b` are at most one edit apart: one substitution,
 * insertion, deletion, or swap of two adjacent letters ("shleter").
 */
export function levenshtein1(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    const diffs: number[] = [];
    for (let k = 0; k < a.length && diffs.length <= 2; k += 1) {
      if (a[k] !== b[k]) diffs.push(k);
    }
    if (
      diffs.length === 2 &&
      diffs[1] === diffs[0] + 1 &&
      a[diffs[0]] === b[diffs[1]] &&
      a[diffs[1]] === b[diffs[0]]
    ) {
      return true;
    }
  }

  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i += 1;
      j += 1;
    } else {
      edits += 1;
      if (edits > 1) return false;
      if (shorter.length === longer.length) {
        i += 1;
        j += 1;
      } else {
        j += 1;
      }
    }
  }
  if (j < longer.length) edits += longer.length - j;
  return edits <= 1;
}

function fieldHits(
  fieldText: string,
  fieldTokens: string[],
  queryTokens: string[],
  phrases: string[],
): number {
  if (!fieldText) return 0;
  let hits = 0;
  for (const phrase of phrases) {
    if (fieldText.includes(phrase)) hits += 2;
  }
  for (const qt of queryTokens) {
    if (qt.length === 0) continue;
    let matched = false;
    for (const ft of fieldTokens) {
      if (ft === qt) {
        hits += 1;
        matched = true;
        break;
      }
      if (qt.length >= 4 && ft.startsWith(qt)) {
        hits += 0.7;
        matched = true;
        break;
      }
    }
    if (matched) continue;
    // Cheap fuzzy: only for tokens long enough to be meaningful.
    if (qt.length >= 4) {
      for (const ft of fieldTokens) {
        if (Math.abs(ft.length - qt.length) <= 1 && levenshtein1(ft, qt)) {
          hits += 0.5;
          break;
        }
      }
    }
  }
  return hits;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface ScoredProgram {
  program: Program;
  score: number;
}

export function scoreProgram(program: Program, query: string): number {
  if (!query.trim()) return 0;
  const { tokens, phrases } = expandQueryTokens(query);
  const bag = buildFieldBag(program);

  let total = 0;
  (Object.keys(FIELD_WEIGHTS) as Array<keyof typeof FIELD_WEIGHTS>).forEach((field) => {
    const text = bag[field].toLowerCase();
    const fieldTokens = tokenize(text);
    const hits = fieldHits(text, fieldTokens, tokens, phrases);
    total += hits * FIELD_WEIGHTS[field];
  });
  return total;
}

export function searchPrograms(
  programs: Program[], query: string, options: { location?: ServiceArea | null } = {},
): ScoredProgram[] {
  const context = resourceSearchContext(query, options.location);
  if (context.needsChoice) return [];
  // A city in several counties (Salem, Portland) searches all of them.
  const candidates = context.locations.length
    ? programs.filter(program => context.locations.some(area => programServesArea(program, area.state, area.county)))
    : programs;
  // "Spokane" and "help in Spokane" browse the coverage area, including
  // statewide services whose descriptions may never mention the city.
  const trimmed = context.mention && tokenize(context.text).every(token => STOPWORDS.has(token))
    ? '' : context.text.trim();
  if (!trimmed) {
    return candidates.map((program) => ({ program, score: 0 }));
  }
  const scored: ScoredProgram[] = candidates.map((program) => ({
    program,
    score: scoreProgram(program, trimmed),
  }));
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.program.priority_score !== a.program.priority_score) {
        return b.program.priority_score - a.program.priority_score;
      }
      return a.program.program_name.localeCompare(b.program.program_name);
    });
}
