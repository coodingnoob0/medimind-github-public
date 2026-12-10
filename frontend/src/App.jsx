import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import RequireAuth, { RequireContext } from './components/RequireAuth.jsx';
import AppShell from './layouts/AppShell.jsx';
import { useAuth, homePath } from './context/AuthContext.jsx';
import { PatientScopeLayout } from './context/PatientScope.jsx';
import { Loading } from './components/ui.jsx';
import {
  LoginPage,
  ForgotPasswordPage,
  ResetPasswordPage,
  SignupPage,
  VerifyPage,
  ProviderAccessRequestPage,
  ProviderRequestStatusPage,
  ProviderSetupPage,
  InvitePage,
} from './pages/auth.jsx';
import PatientDashboard from './pages/patient/Dashboard.jsx';
import MedicationList from './pages/patient/MedicationList.jsx';
import MedicationForm from './pages/patient/MedicationForm.jsx';
import MedicationDetail from './pages/patient/MedicationDetail.jsx';

import CaretakerManagement from './pages/patient/CaretakerManagement.jsx';
import ProviderManagement from './pages/patient/ProviderManagement.jsx';
import Activity from './pages/patient/Activity.jsx';
import Settings from './pages/shared/Settings.jsx';
import { CaretakerHome, CaretakerAddPatient } from './pages/caretaker.jsx';
import { ProviderDashboard, ProviderAddPatient, AlertRules } from './pages/provider.jsx';
import { AdminRequests } from './pages/admin/Requests.jsx';
import AdminOverview from './pages/admin/Overview.jsx';
import AdminAccounts from './pages/admin/Accounts.jsx';
import AdminSystem from './pages/admin/System.jsx';
import AdminDemo from './pages/admin/Demo.jsx';
import DevOutbox from './pages/dev/Outbox.jsx';
import GetStarted from './pages/GetStarted.jsx';

// Chart.js only loads with the reports page.
const AdherenceReports = lazy(() => import('./pages/patient/AdherenceReports.jsx'));

// Patient pages, shared by /me, /caretaking/patients/:patientId and
// /provider/patients/:patientId. Access is decided by the API per request.
function patientScopedRoutes() {
  return (
    <>
      <Route index element={<Navigate to="dashboard" replace />} />
      <Route path="dashboard" element={<PatientDashboard />} />
      <Route path="medications" element={<MedicationList />} />
      <Route path="medications/new" element={<MedicationForm />} />
      <Route path="medications/:medicationId" element={<MedicationDetail />} />
      <Route path="medications/:medicationId/edit" element={<MedicationForm />} />
      <Route
        path="reports"
        element={
          <Suspense fallback={<Loading />}>
            <AdherenceReports />
          </Suspense>
        }
      />
    </>
  );
}

// Old caregiver signup links (in invites already sent) keep working.
function ToSignup() {
  const { search } = useLocation();
  return <Navigate to={`/signup${search}`} replace />;
}

function Home() {
  const { loading, user, contexts } = useAuth();
  if (loading) return <Loading />;
  return <Navigate to={user ? homePath(contexts) : '/login'} replace />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password/:token" element={<ResetPasswordPage />} />
      <Route path="/signup" element={<SignupPage />} />
      <Route path="/signup/caretaker" element={<ToSignup />} />
      <Route path="/verify" element={<VerifyPage />} />
      <Route path="/provider-access" element={<ProviderAccessRequestPage />} />
      <Route path="/provider-access/status/:token" element={<ProviderRequestStatusPage />} />
      <Route path="/provider-setup/:token" element={<ProviderSetupPage />} />
      <Route path="/invite/:kind/:token" element={<InvitePage />} />

      <Route element={<RequireAuth />}>
        <Route element={<AppShell />}>
          <Route path="/me" element={<PatientScopeLayout base="/me" />}>
            {patientScopedRoutes()}
            <Route path="caretakers" element={<CaretakerManagement />} />
            <Route path="providers" element={<ProviderManagement />} />
            <Route path="activity" element={<Activity />} />
          </Route>
          <Route path="/me/settings" element={<Settings variant="patient" />} />
          <Route path="/get-started" element={<GetStarted />} />

          <Route path="/caretaking">
            <Route index element={<CaretakerHome />} />
            <Route path="add" element={<CaretakerAddPatient />} />
            <Route path="settings" element={<Settings variant="caretaker" />} />
            <Route path="patients/:patientId" element={<PatientScopeLayout base="/caretaking/patients" />}>
              {patientScopedRoutes()}
            </Route>
          </Route>

          <Route path="/provider" element={<RequireContext type="provider" />}>
            <Route index element={<ProviderDashboard />} />
            <Route path="add" element={<ProviderAddPatient />} />
            <Route path="alert-rules" element={<AlertRules />} />
            <Route path="settings" element={<Settings variant="provider" />} />
            <Route path="patients/:patientId" element={<PatientScopeLayout base="/provider/patients" />}>
              {patientScopedRoutes()}
            </Route>
          </Route>

          <Route path="/admin" element={<RequireContext type="admin" />}>
            <Route index element={<AdminOverview />} />
            <Route path="accounts" element={<AdminAccounts />} />
            <Route path="requests" element={<AdminRequests />} />
            <Route path="system" element={<AdminSystem />} />
            <Route path="demo" element={<AdminDemo />} />
            <Route path="settings" element={<Settings variant="admin" />} />
          </Route>

          {/* The API decides whether test tools are on (env.testTools). */}
          <Route element={<RequireContext type="admin" />}>
            <Route path="/dev/outbox" element={<DevOutbox />} />
          </Route>
        </Route>
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
