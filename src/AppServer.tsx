import AppRoutes, { type PublicPageComponents } from './AppRoutes';
import Home from './pages/Home';
import Resources from './pages/Resources';
import ResourceDetail from './pages/ResourceDetail';
import AffordableHousing from './pages/AffordableHousing';
import AffordablePropertyDetail from './pages/AffordablePropertyDetail';
import CountyHelp from './pages/CountyHelp';
import Waitlist from './pages/Waitlist';
import WaitlistDetail from './pages/WaitlistDetail';
import Mission from './pages/Mission';
import Privacy from './pages/Privacy';
import Terms from './pages/Terms';
import Help from './pages/Help';
import Accessibility from './pages/Accessibility';
import Contact from './pages/Contact';
import ForOrganizations from './pages/ForOrganizations';
import DeleteAccount from './pages/DeleteAccount';
import NotFound from './pages/NotFound';

const publicPages: PublicPageComponents = {
  Home,
  Resources,
  ResourceDetail,
  AffordableHousing,
  AffordablePropertyDetail,
  CountyHelp,
  Waitlist,
  WaitlistDetail,
  Mission,
  Privacy,
  Terms,
  Help,
  Accessibility,
  Contact,
  ForOrganizations,
  DeleteAccount,
  NotFound,
};

export default function AppServer() {
  return <AppRoutes publicPages={publicPages} />;
}
