import {
  BarChart3,
  ClipboardList,
  Cog,
  Compass,
  FastForward,
  HeartHandshake,
  History,
  LayoutDashboard,
  Mail,
  Pill,
  ShieldAlert,
  Stethoscope,
  UserPlus,
  Users,
} from 'lucide-react';

// One sidebar for every role an account holds, in sections, instead of a
// "Viewing as" switcher. Roles come from GET /api/me contexts, which the API
// builds from what the account actually has (see routes/me.js).

const patientPages = (base) => [
  { to: `${base}/dashboard`, label: 'Dashboard', icon: LayoutDashboard },
  { to: `${base}/medications`, label: 'Medications', icon: Pill },
  { to: `${base}/reports`, label: 'Adherence Reports', icon: BarChart3 },
];

const has = (contexts, type) => contexts.some((c) => c.type === type);

export function settingsPath(contexts) {
  if (has(contexts, 'patient')) return '/me/settings';
  if (has(contexts, 'caretaker')) return '/caretaking/settings';
  if (has(contexts, 'provider')) return '/provider/settings';
  if (has(contexts, 'admin')) return '/admin/settings';
  return '/me/settings';
}

// Sections: { title, overview?, items }. An item is either a page
// ({ to, label, icon, end }) or a person ({ person, to, label, attention,
// active, children }) whose pages show while you're looking at them.
export function buildNav(pathname, contexts, { providerPatient } = {}) {
  const sections = [];
  const caretaker = contexts.find((c) => c.type === 'caretaker');

  const isPatient = has(contexts, 'patient');
  const personal = isPatient || caretaker;

  if (isPatient) {
    sections.push({
      title: 'My health',
      items: [
        ...patientPages('/me'),
        { to: '/me/caretakers', label: 'Caretakers', icon: HeartHandshake },
        { to: '/me/providers', label: 'Care Providers', icon: Stethoscope },
        { to: '/me/activity', label: 'Activity', icon: History },
      ],
    });
  }

  if (caretaker) {
    const people = (caretaker.patients || []).map((p) => {
      const base = `/caretaking/patients/${p.id}`;
      const active = pathname.startsWith(`${base}/`);
      return { person: true, to: `${base}/dashboard`, label: p.name, attention: p.needsAttention, active, children: active ? patientPages(base) : null };
    });
    sections.push({
      title: 'People I care for',
      overview: '/caretaking',
      items: [...people, { to: '/caretaking/add', label: people.length ? 'Add someone' : 'Add someone you care for', icon: UserPlus, quiet: true }],
    });
  }

  // Nobody picks a role: offer whichever half the account isn't using yet.
  if (!personal && !has(contexts, 'provider') && !has(contexts, 'admin')) {
    sections.push({ title: null, items: [{ to: '/get-started', label: 'Get started', icon: Compass }] });
  } else if (isPatient && !caretaker) {
    sections[0].items.push({ to: '/get-started', label: 'Help someone you care for', icon: UserPlus, quiet: true });
  } else if (caretaker && !isPatient) {
    sections[sections.length - 1].items.push({ to: '/get-started', label: 'Track my own medications', icon: Pill, quiet: true });
  }

  if (has(contexts, 'provider')) {
    const items = [
      { to: '/provider', label: 'My Patients', icon: Users, end: true },
      { to: '/provider/alert-rules', label: 'Alert Rules', icon: ShieldAlert },
    ];
    const m = pathname.match(/^\/provider\/patients\/([^/]+)/);
    if (m) {
      const base = `/provider/patients/${m[1]}`;
      items.splice(1, 0, { person: true, to: `${base}/dashboard`, label: providerPatient || 'Patient', active: true, children: patientPages(base) });
    }
    sections.push({ title: 'Care provider', items });
  }

  if (has(contexts, 'admin')) {
    const items = [
      { to: '/admin', label: 'Overview', icon: LayoutDashboard, end: true },
      { to: '/admin/accounts', label: 'Accounts', icon: Users },
      { to: '/admin/requests', label: 'Provider Requests', icon: ClipboardList },
      { to: '/admin/system', label: 'System', icon: Cog },
    ];
    // Production shows it only while the server has test tools on (see env.js).
    const admin = contexts.find((c) => c.type === 'admin');
    if (import.meta.env.DEV || admin.testTools) items.push({ to: '/dev/outbox', label: import.meta.env.DEV ? 'Dev outbox' : 'Test outbox', icon: Mail });
    // Production shows it only with ENABLE_DEMO_CONTROLS on.
    if (admin.demoControls) items.push({ to: '/admin/demo', label: 'Demo controls', icon: FastForward });
    sections.push({ title: 'Admin', items });
  }

  // A single section needs no heading.
  if (sections.length === 1) sections[0] = { ...sections[0], title: null };
  return { sections, settingsPath: settingsPath(contexts) };
}

// The provider-scoped patient id in the current URL, if any.
export const providerPatientId = (pathname) => pathname.match(/^\/provider\/patients\/([^/]+)/)?.[1] || null;
