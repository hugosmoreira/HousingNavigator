import { serviceAreaLabel, serviceAreaSummary } from '../data/serviceAreas';
import type { ServiceArea } from '../types';
import type { resourceSearchContext } from '../utils/resourceSearchLocation';

interface Props {
  context: ReturnType<typeof resourceSearchContext>;
  onSelect: (location: ServiceArea) => void;
  onUseQuery: () => void;
}

export default function ResourceLocationNotice({ context, onSelect, onUseQuery }: Props) {
  const { mention, locations, needsChoice, choices, status, manual } = context;
  const matchesMention = choices.some(choice => locations.some(area => choice.state === area.state && choice.county === area.county));
  const conflict = manual && choices.length > 0 && !matchesMention;
  // The search named a place we could not apply. It covers every area instead
  // of showing nothing, and says so.
  const suggested = !manual && status === 'suggestion';
  const unknown = !manual && status === 'unrecognized';
  // A city in several counties searches all of them and offers each one.
  const severalAreas = !manual && locations.length > 1;
  const offered = needsChoice || suggested || severalAreas ? choices : [];
  // The adjacent Area control already shows the applied location. Only ask
  // for attention when there is something to choose, explain or undo.
  const visible = needsChoice || suggested || unknown || severalAreas || conflict;
  return <div id="resource-location-notice" className={visible ? 'mt-3 text-sm text-on-surface-variant' : 'sr-only'}>
    <p role="status" aria-live="polite" aria-atomic="true">
      {needsChoice ? `Which area did you mean by “${mention}”?`
        : suggested ? `Showing results from all of Oregon and Washington. Did you mean one of these areas for “${mention}”?`
          : unknown ? `We didn’t find “${mention}” in our list of Oregon and Washington places, so this search covers all areas. Choose an area above to narrow it.`
            : locations.length ? `Searching services covering ${serviceAreaSummary(locations)}, including statewide services.${severalAreas ? ' Narrow it to one area:' : ''}`
              : 'Searching across Oregon and Washington.'}
      {conflict && ` Your selected area is used instead of “${mention}” in the search.`}
    </p>
    {offered.length > 0 && <div className="mt-2 flex flex-wrap gap-2">
      {offered.map(choice => <button type="button" key={`${choice.state}:${choice.county}`}
        onClick={() => onSelect(choice)}
        className="min-h-11 rounded-full border border-primary/30 bg-surface-container-lowest px-4 py-2 text-primary font-medium hover:bg-primary/10">
        {serviceAreaLabel(choice)}
      </button>)}
    </div>}
    {conflict && <button type="button" onClick={onUseQuery}
      className="font-semibold text-primary underline underline-offset-2 min-h-11">Use location from search</button>}
  </div>;
}
