import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { readAllPages } from '../../lib/readAllPages';
import { requireSupabase } from '../../lib/supabaseClient';
import { WAITLIST_TYPES, WAITLIST_TYPE_LABELS } from '../../data/affordableHousing';
import { COUNTIES_BY_STATE, STATE_NAMES, SUPPORTED_STATES, isSupportedState } from '../../data/serviceAreas';
import type { AffordablePropertyRow, WaitlistRow } from '../../services/data/dbTypes';
import type { SupportedState, WaitlistStatus, WaitlistType } from '../../types';
import { Field, Select, TextArea, TextInput, Toggle } from './FormField';
import { publicPagesChanged } from '../publicPagesStore';
import {
  cleanServedCounties,
  otherCountyChoices,
  toggleServedCounty,
  unknownServedCounties,
} from '../waitlistServedCounties';

/** Today's date in the admin's own time zone, as YYYY-MM-DD for a date input. */
function todayLocalIsoDate(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

const STATUSES: Array<{ value: WaitlistStatus; label: string }> = [
  { value: 'open', label: 'Open' },
  { value: 'limited', label: 'Limited' },
  { value: 'closed', label: 'Closed' },
  { value: 'unknown', label: 'Unknown' },
];

type WaitlistDraft = Omit<WaitlistRow, 'id'> & { notes?: string | null };

const EMPTY: WaitlistDraft = {
  housing_authority: '',
  program_name: '',
  county: 'Multnomah',
  city: '',
  state: '',
  status: 'unknown',
  application_link: '',
  source_url: '',
  last_checked: null,
  notes: null,
  public_notes: '',
  internal_notes: '',
  published: false,
  waitlist_type: 'other',
  affordable_property_id: null,
  served_counties: [],
};

export interface WaitlistFormProps {
  mode: 'new' | 'edit';
  waitlistId?: string;
}

export default function WaitlistForm({ mode, waitlistId }: WaitlistFormProps) {
  const navigate = useNavigate();
  const [draft, setDraft] = useState<WaitlistDraft>(EMPTY);
  const [loading, setLoading] = useState(mode === 'edit');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [properties, setProperties] = useState<AffordablePropertyRow[]>([]);
  // The saved status and check date, so a status edit can move "Last
  // checked" to today and a reverted status can restore the saved date.
  const loaded = useRef<{ status: WaitlistStatus; lastChecked: string | null } | null>(null);
  const lastCheckedTouched = useRef(false);
  // Does the database have the served_counties column (migration 0034)?
  // null: not known yet. false: no, so the field is hidden and never sent.
  const [countiesReady, setCountiesReady] = useState<boolean | null>(null);

  useEffect(() => {
    if (mode !== 'new') return;
    let active = true;
    void requireSupabase()
      .then((client) => client.from('waitlists_admin').select('served_counties').limit(1))
      .then(({ error: err }) => {
        if (active) setCountiesReady(!err);
      })
      .catch(() => {
        if (active) setCountiesReady(false);
      });
    return () => { active = false; };
  }, [mode]);

  useEffect(() => {
    let active = true;
    // Every property for the picker, in pages so a long list is never cut.
    void requireSupabase().then((client) => readAllPages<AffordablePropertyRow>((from, to) => client
      .from('affordable_properties_admin')
      .select('id,name,city,state,linked_waitlist_id')
      .order('name').order('id').range(from, to)))
      .then((rows) => {
        if (active) setProperties(rows);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load affordable properties');
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (mode !== 'edit' || !waitlistId) return;
    let active = true;
    (async () => {
      try {
        const client = await requireSupabase();
        // Read via waitlists_admin (migration 0010): internal_notes is no
        // longer selectable from the base table by the authenticated role.
        // Writes below still target the base table (unchanged grants + RLS).
        const { data, error: err } = await client
          .from('waitlists_admin')
          .select('*')
          .eq('id', waitlistId)
          .maybeSingle();
        if (err) throw err;
        if (!data) throw new Error('Waitlist not found');
        if (!active) return;
        const row = data as WaitlistRow;
        loaded.current = { status: row.status, lastChecked: row.last_checked ?? null };
        lastCheckedTouched.current = false;
        setCountiesReady(Array.isArray(row.served_counties));
        setDraft({
          housing_authority: row.housing_authority,
          program_name: row.program_name ?? '',
          county: row.county,
          city: row.city ?? '',
          state: row.state ?? '',
          status: row.status,
          application_link: row.application_link ?? '',
          source_url: row.source_url ?? '',
          last_checked: row.last_checked ?? null,
          notes: row.notes,
          public_notes: row.public_notes ?? row.notes ?? '',
          internal_notes: row.internal_notes ?? '',
          published: row.published,
          waitlist_type: row.waitlist_type ?? 'other',
          affordable_property_id: row.affordable_property_id ?? null,
          served_counties: row.served_counties ?? [],
        });
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [mode, waitlistId]);

  function update<K extends keyof WaitlistDraft>(key: K, value: WaitlistDraft[K]) {
    setDraft((prev) => ({ ...prev, [key]: value }));
  }

  // A status change is a fresh check, so the public "Checked" date should
  // say today unless the admin entered a date themselves.
  function updateStatus(next: WaitlistStatus) {
    const saved = loaded.current;
    setDraft((prev) => {
      if (mode !== 'edit' || !saved || lastCheckedTouched.current) {
        return { ...prev, status: next };
      }
      return {
        ...prev,
        status: next,
        last_checked: next === saved.status ? saved.lastChecked : todayLocalIsoDate(),
      };
    });
  }

  const selectedState: SupportedState = isSupportedState(draft.state) ? draft.state : 'OR';
  const servedCounties = draft.served_counties ?? [];
  const unknownCounties = unknownServedCounties(servedCounties, selectedState);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const client = await requireSupabase();
      const payload = sanitize(draft, selectedState, countiesReady === true);
      if (mode === 'new') {
        const insertPayload = { ...payload, id: slugify(payload.housing_authority, payload.program_name) };
        const { data, error: err } = await client
          .from('waitlists')
          .insert(insertPayload)
          .select('id')
          .single();
        if (err) throw err;
        publicPagesChanged();
        navigate(`/admin/waitlists/${(data as { id: string }).id}/edit`, { replace: true });
        return;
      }
      if (!waitlistId) return;

      // Save the status/details. Followers of this waitlist are emailed
      // AUTOMATICALLY by the DB trigger `on_waitlist_status_change`
      // (migration 0009) whenever the status opens up — there is nothing to
      // confirm or send from here, and the function de-dupes within 24h.
      const { error: err } = await client
        .from('waitlists')
        .update(payload)
        .eq('id', waitlistId);
      if (err) throw err;

      publicPagesChanged();
      navigate('/admin/waitlists');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!waitlistId) return;
    if (!window.confirm('Delete this waitlist? This cannot be undone.')) return;
    setSaving(true);
    try {
      const client = await requireSupabase();
      const { error: err } = await client.from('waitlists').delete().eq('id', waitlistId);
      if (err) throw err;
      publicPagesChanged();
      navigate('/admin/waitlists');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="max-w-3xl mx-auto px-6 py-16 text-center text-on-surface-variant">
        Loading…
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto px-6 lg:px-10 py-10">
      <Link
        to="/admin/waitlists"
        className="inline-flex items-center gap-1.5 text-sm text-on-surface-variant hover:text-on-surface mb-6"
      >
        <ArrowLeft className="w-4 h-4" /> Back to waitlists
      </Link>

      <div className="flex items-center justify-between mb-8 gap-4 flex-wrap">
        <h1 className="text-2xl font-headline font-bold tracking-tight">
          {mode === 'new' ? 'New waitlist' : 'Edit waitlist'}
        </h1>
        <Toggle
          label={draft.published ? 'Published' : 'Draft'}
          hint={
            draft.published
              ? 'Visible on the public Waitlists page.'
              : 'Hidden from the public site until you publish.'
          }
          checked={draft.published}
          onChange={(value) => update('published', value)}
        />
      </div>

      {error && (
        <div className="mb-6 rounded-xl border border-error/30 bg-error/5 px-4 py-3 text-sm text-error">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-8">
        <Section title="Identity">
          <Field label="Housing authority" required>
            <TextInput
              value={draft.housing_authority}
              onChange={(e) => update('housing_authority', e.target.value)}
              required
            />
          </Field>
          <Field label="Program name" hint="Optional sub-program (e.g. HCV, project-based).">
            <TextInput
              value={draft.program_name ?? ''}
              onChange={(e) => update('program_name', e.target.value)}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Waitlist type" required hint="Use Apartment/property only for a specific building or community.">
              <Select value={draft.waitlist_type ?? 'other'} onChange={(e) => update('waitlist_type', e.target.value as WaitlistType)}>
                {WAITLIST_TYPES.map((type) => <option key={type} value={type}>{WAITLIST_TYPE_LABELS[type]}</option>)}
              </Select>
            </Field>
            <Field label="Affordable property" hint="Optional. Links this status to a property detail page.">
              <Select value={draft.affordable_property_id ?? ''} onChange={(e) => update('affordable_property_id', e.target.value || null)}>
                <option value="">No linked property</option>
                {properties
                  .filter((property) => !property.linked_waitlist_id || property.linked_waitlist_id === waitlistId)
                  .map((property) => <option key={property.id} value={property.id}>{property.name} — {property.city}, {property.state}</option>)}
              </Select>
            </Field>
          </div>
        </Section>

        <Section title="Location">
          <div className="grid sm:grid-cols-3 gap-4">
            <Field label="County" required>
              <Select
                value={draft.county}
                onChange={(e) => update('county', e.target.value)}
              >
                {COUNTIES_BY_STATE[selectedState].map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="City">
              <TextInput
                value={draft.city ?? ''}
                onChange={(e) => update('city', e.target.value)}
              />
            </Field>
            <Field label="State">
              <Select value={selectedState} onChange={(e) => {
                const next = e.target.value as SupportedState;
                const county = COUNTIES_BY_STATE[next].includes(draft.county) ? draft.county : COUNTIES_BY_STATE[next][0];
                // Other counties belong to the list's own state, so a new state keeps only its own.
                setDraft((prev) => ({
                  ...prev,
                  state: next,
                  county,
                  served_counties: cleanServedCounties(prev.served_counties, next, county),
                }));
              }}>
                {SUPPORTED_STATES.map((state) => <option key={state} value={state}>{state}</option>)}
              </Select>
            </Field>
          </div>
          {countiesReady === false && (
            <p className="text-xs text-on-surface-variant">
              Other counties served: this field is not ready yet. The database needs migration 0034 first.
              You can still save this waitlist.
            </p>
          )}
          {countiesReady && (
            <fieldset>
              <legend className="text-sm font-medium text-on-surface">Other counties served</legend>
              <p className="mt-0.5 text-xs text-on-surface-variant">
                Choose every other county that this same list serves. Choose a county only when the
                provider's own page names it. Choose none when the list serves only {draft.county} County.
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {otherCountyChoices(selectedState, draft.county).map((county) => {
                  const checked = servedCounties.includes(county);
                  return (
                    <label
                      key={county}
                      className={`cursor-pointer rounded-full border px-3 py-1.5 text-sm ${checked ? 'border-primary bg-primary/10 font-semibold text-primary' : 'border-surface-container-highest text-on-surface-variant'}`}
                    >
                      <input
                        type="checkbox"
                        className="sr-only"
                        checked={checked}
                        onChange={() => update('served_counties', toggleServedCounty(servedCounties, county))}
                      />
                      {county}
                    </label>
                  );
                })}
              </div>
              {unknownCounties.length > 0 && (
                <p role="alert" className="mt-2 text-xs text-error">
                  Saved now, but not a county of {STATE_NAMES[selectedState]}: {unknownCounties.join(', ')}.
                  Saving this form removes {unknownCounties.length === 1 ? 'it' : 'them'}.
                </p>
              )}
            </fieldset>
          )}
        </Section>

        <Section title="Status & links">
          <div className="grid sm:grid-cols-2 gap-4">
            <Field
              label="Current status"
              required
              hint="Followers are emailed automatically when this opens up (e.g. Closed → Open)."
            >
              <Select
                value={draft.status}
                onChange={(e) => updateStatus(e.target.value as WaitlistStatus)}
              >
                {STATUSES.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label="Last checked"
              hint={mode === 'edit' ? 'Moves to today when you change the status.' : undefined}
            >
              <TextInput
                type="date"
                value={draft.last_checked ?? ''}
                onChange={(e) => {
                  lastCheckedTouched.current = true;
                  update('last_checked', e.target.value || null);
                }}
              />
            </Field>
          </div>
          <div className="grid sm:grid-cols-2 gap-4">
            <Field label="Application link" hint="Where applicants apply or check status.">
              <TextInput
                type="url"
                value={draft.application_link ?? ''}
                onChange={(e) => update('application_link', e.target.value)}
              />
            </Field>
            <Field label="Source URL" hint="Where you confirmed this status.">
              <TextInput
                type="url"
                value={draft.source_url ?? ''}
                onChange={(e) => update('source_url', e.target.value)}
              />
            </Field>
          </div>
        </Section>

        <Section title="Notes">
          <Field label="Public notes" hint="Visible on the public Waitlists page.">
            <TextArea
              value={draft.public_notes ?? ''}
              onChange={(e) => update('public_notes', e.target.value)}
            />
          </Field>
          <Field label="Internal notes" hint="Admin-only; never shown publicly.">
            <TextArea
              value={draft.internal_notes ?? ''}
              onChange={(e) => update('internal_notes', e.target.value)}
            />
          </Field>
        </Section>

        <div className="flex items-center justify-between gap-4 flex-wrap pt-4 border-t border-surface-container-highest">
          {mode === 'edit' ? (
            <button
              type="button"
              onClick={handleDelete}
              disabled={saving}
              className="text-sm font-semibold text-error hover:underline disabled:opacity-60"
            >
              Delete waitlist
            </button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-3">
            <Link
              to="/admin/waitlists"
              className="text-sm font-semibold text-on-surface-variant hover:text-on-surface px-4 py-2"
            >
              Cancel
            </Link>
            <button
              type="submit"
              disabled={saving}
              className="rounded-full bg-primary text-on-primary font-semibold text-sm px-5 py-2 hover:bg-primary-dim disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {saving ? 'Saving…' : mode === 'new' ? 'Create waitlist' : 'Save changes'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4">
      <h2 className="text-sm font-semibold uppercase tracking-wider text-on-surface-variant">
        {title}
      </h2>
      {children}
    </section>
  );
}

function emptyToNull(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * The row to save. served_counties is sent only when the database has the
 * column (migration 0034); a save that names a missing column would fail.
 */
function sanitize(
  draft: WaitlistDraft,
  state: SupportedState,
  withServedCounties: boolean,
): WaitlistDraft {
  const { served_counties: servedCounties, ...rest } = draft;
  return {
    ...rest,
    ...(withServedCounties
      ? { served_counties: cleanServedCounties(servedCounties, state, draft.county) }
      : {}),
    housing_authority: draft.housing_authority.trim(),
    program_name: emptyToNull(draft.program_name),
    city: emptyToNull(draft.city),
    state: emptyToNull(draft.state),
    application_link: emptyToNull(draft.application_link),
    source_url: emptyToNull(draft.source_url),
    public_notes: emptyToNull(draft.public_notes),
    internal_notes: emptyToNull(draft.internal_notes),
    notes: emptyToNull(draft.public_notes),
    last_checked: draft.last_checked || null,
  };
}

function slugify(authority: string, program: string | null): string {
  const base = [authority, program].filter(Boolean).join(' ').toLowerCase();
  const slug = base
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  const suffix = Math.random().toString(36).slice(2, 6);
  return slug ? `${slug}-${suffix}` : `waitlist-${suffix}`;
}
