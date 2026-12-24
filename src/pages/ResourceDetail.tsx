import { useLocation, useParams } from 'react-router-dom';
import ResourceDetailView from '../components/ResourceDetailView';
import RouteLoading from '../components/RouteLoading';
import { RESOURCE_LISTINGS, useListingLookup } from '../hooks/useListingLookup';
import { usePrograms } from '../hooks/usePrograms';
import { findResourceBySlug } from '../lib/entityRoutes';
import NotFound from './NotFound';
import { useClientReady } from '../hooks/useClientReady';
import { readDirectoryReturn } from '../utils/resourceDirectoryState';

export default function ResourceDetail() {
  const { slug = '' } = useParams();
  const location = useLocation();
  const clientReady = useClientReady();
  const returnTo = clientReady ? readDirectoryReturn(location.state?.resourceDirectory) : undefined;
  const { programs, settled, error } = usePrograms();
  const program = findResourceBySlug(programs, slug);
  const lookup = useListingLookup(RESOURCE_LISTINGS, slug, program, settled);

  if (lookup === 'loading') return <RouteLoading />;
  if (!program) return <NotFound />;
  return <ResourceDetailView program={program} error={error} returnTo={returnTo} />;
}
