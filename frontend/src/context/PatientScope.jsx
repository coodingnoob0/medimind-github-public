import { createContext, useContext } from 'react';
import { Outlet, useParams } from 'react-router-dom';
import { useAuth } from './AuthContext.jsx';
import { useApi } from '../hooks/useApi.js';
import ViewingBanner from '../components/ViewingBanner.jsx';
import { Loading, EmptyState } from '../components/ui.jsx';

// Patient pages are reused in three places: the patient's own view (/me),
// and a caretaker's or provider's scoped view (/caretaking/patients/:id,
// /provider/patients/:id). This resolves whose data is shown, what the
// viewer may do (from the API, which re-checks the relationship), and
// shows the "Viewing:" banner when it isn't the viewer's own data.
const PatientScopeContext = createContext(null);

export function PatientScopeLayout({ base }) {
  const { patientId: routeId } = useParams();
  const { user } = useAuth();
  const patientId = routeId || user.id;
  const { data, error, loading, reload } = useApi(`/patients/${patientId}`);

  if (loading && !data) return <Loading />;
  if (error || !data) {
    return <EmptyState title="Not available">You don't have access to this patient's information.</EmptyState>;
  }
  const isOwn = data.relation === 'self';
  const value = {
    patientId,
    patient: data.patient,
    relation: data.relation,
    caps: data.capabilities,
    isOwn,
    base: routeId ? `${base}/${patientId}` : base,
    viewerZone: user.timezone,
    reload,
  };
  return (
    <PatientScopeContext.Provider value={value}>
      {!isOwn && <ViewingBanner patientName={data.patient.name} relation={data.relation} />}
      <Outlet />
    </PatientScopeContext.Provider>
  );
}

export function usePatientScope() {
  return useContext(PatientScopeContext);
}
