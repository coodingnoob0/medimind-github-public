import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { Loading } from './ui.jsx';

// Logged in AND fully verified. Unverified accounts go to /verify.
export default function RequireAuth() {
  const { loading, user } = useAuth();
  const location = useLocation();
  if (loading) return <Loading label="Opening MediMind" />;
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname)}`} replace />;
  if (user.accountStatus !== 'active') return <Navigate to={`/verify?next=${encodeURIComponent(location.pathname)}`} replace />;
  return <Outlet />;
}

export function RequireContext({ type }) {
  const { contexts } = useAuth();
  if (!contexts.some((c) => c.type === type)) return <Navigate to="/" replace />;
  return <Outlet />;
}
