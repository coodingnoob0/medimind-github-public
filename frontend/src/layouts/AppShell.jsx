import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { ChevronDown, LogOut, Menu, Settings, X } from 'lucide-react';
import { useAuth, homePath } from '../context/AuthContext.jsx';
import { buildNav, providerPatientId } from './navigation.js';
import { useApi } from '../hooks/useApi.js';
import { Wordmark } from '../components/CenteredCard.jsx';
import ProfileId from '../components/ProfileId.jsx';
import NotificationBell from '../components/NotificationBell.jsx';

function Initials({ user, className = 'size-8 text-sm' }) {
  return (
    <span className={`grid shrink-0 place-items-center rounded-full bg-brand-soft font-medium text-brand ${className}`}>
      {(user.firstName?.[0] || '') + (user.lastName?.[0] || '')}
    </span>
  );
}

const initialsOf = (name = '') =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');

const linkClass = (active, quiet) =>
  `flex items-center gap-3 rounded-lg px-3 py-2 text-[0.9375rem] transition-colors ${
    active ? 'bg-brand-soft font-medium text-brand' : quiet ? 'text-muted hover:bg-paper hover:text-ink' : 'text-ink-soft hover:bg-paper hover:text-ink'
  }`;

function PageLink({ item, onNavigate }) {
  return (
    <NavLink to={item.to} end={item.end} onClick={onNavigate} className={({ isActive }) => linkClass(isActive, item.quiet)}>
      <item.icon className="size-[1.125rem] shrink-0" aria-hidden />
      {item.label}
    </NavLink>
  );
}

// Someone you care for (or a provider's patient): an avatar, their name,
// a red dot when a missed-dose alert is waiting, and their pages underneath
// while you're looking at them.
function PersonLink({ item, onNavigate }) {
  return (
    <>
      <Link to={item.to} onClick={onNavigate} className={linkClass(item.active && !item.children, false)} aria-current={item.active ? 'true' : undefined}>
        <span className={`relative grid size-6 shrink-0 place-items-center rounded-full text-[0.6875rem] font-medium ${item.active ? 'bg-brand text-white' : 'bg-paper text-ink-soft ring-1 ring-line'}`}>
          {initialsOf(item.label)}
          {item.attention && <span className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-missed ring-2 ring-card" />}
        </span>
        <span className={`min-w-0 flex-1 truncate ${item.active ? 'font-medium text-ink' : ''}`}>{item.label}</span>
        {item.attention && <span className="sr-only">(needs attention)</span>}
      </Link>
      {item.children && (
        <ul className="mt-0.5 mb-1 ml-[1.375rem] space-y-0.5 border-l border-line pl-2">
          {item.children.map((c) => (
            <li key={c.to}>
              <NavLink to={c.to} onClick={onNavigate} className={({ isActive }) => `${linkClass(isActive)} py-1.5 text-sm`}>
                <c.icon className="size-4 shrink-0" aria-hidden />
                {c.label}
              </NavLink>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Sidebar({ nav, home, onNavigate }) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-16 shrink-0 items-center px-5">
        <Link to={home} onClick={onNavigate}>
          <Wordmark />
        </Link>
      </div>
      <nav aria-label="Main" className="flex-1 space-y-5 overflow-y-auto px-3 pt-1 pb-4">
        {nav.sections.map((section, i) => (
          <div key={section.title || i}>
            {section.title && (
              <div className="mb-1 flex items-center justify-between px-3">
                <h2 className="text-xs font-medium tracking-wide text-muted uppercase">{section.title}</h2>
                {section.overview && (
                  <Link to={section.overview} onClick={onNavigate} className="text-xs text-brand hover:underline">
                    Overview
                  </Link>
                )}
              </div>
            )}
            <ul className="space-y-0.5">
              {section.items.map((item) => (
                <li key={item.to}>{item.person ? <PersonLink item={item} onNavigate={onNavigate} /> : <PageLink item={item} onNavigate={onNavigate} />}</li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className="border-t border-line p-3">
        <PageLink item={{ to: nav.settingsPath, label: 'Settings', icon: Settings }} onNavigate={onNavigate} />
      </div>
    </div>
  );
}

function AccountMenu({ user, settingsPath, onLogout }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => {
      if (e.type === 'keydown' ? e.key === 'Escape' : !ref.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        className="flex items-center gap-2 rounded-full p-1 hover:bg-paper sm:rounded-lg sm:py-1.5 sm:pr-2"
      >
        <Initials user={user} />
        <span className="hidden max-w-40 truncate text-sm font-medium sm:inline">{user.name}</span>
        <ChevronDown className="hidden size-4 text-muted sm:block" aria-hidden />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-40 mt-2 w-72 overflow-hidden rounded-xl border border-line bg-card shadow-(--shadow-pop)">
          <div className="flex items-center gap-3 border-b border-line p-4">
            <Initials user={user} className="size-10" />
            <div className="min-w-0">
              <p className="truncate font-medium">{user.name}</p>
              <p className="truncate text-sm text-muted">{user.email}</p>
            </div>
          </div>
          <div className="border-b border-line px-4 py-3">
            <p className="text-xs text-muted">Profile ID</p>
            <ProfileId value={user.profileId} />
          </div>
          <div className="p-1.5">
            <Link role="menuitem" to={settingsPath} onClick={() => setOpen(false)} className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm hover:bg-paper">
              <Settings className="size-4 text-muted" aria-hidden /> Profile &amp; settings
            </Link>
            <button role="menuitem" onClick={onLogout} className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-paper">
              <LogOut className="size-4 text-muted" aria-hidden /> Log out
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function AppShell() {
  const { user, contexts, logout, refreshMe } = useAuth();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [drawerOpen, setDrawerOpen] = useState(false);
  // A provider's patient isn't in /api/me (providers can have many), so
  // fetch the name of the one being viewed.
  const viewedPatient = providerPatientId(pathname);
  const viewed = useApi(viewedPatient ? `/patients/${viewedPatient}` : null);
  const nav = buildNav(pathname, contexts, { providerPatient: viewed.data?.patient?.name });
  const home = homePath(contexts);

  // Keep "needs attention" dots and newly approved links current.
  useEffect(() => {
    const t = setInterval(() => refreshMe().catch(() => {}), 60000);
    return () => clearInterval(t);
  }, [refreshMe]);

  useEffect(() => {
    if (!drawerOpen) return undefined;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => e.key === 'Escape' && setDrawerOpen(false);
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = '';
      document.removeEventListener('keydown', onKey);
    };
  }, [drawerOpen]);

  return (
    <div className="min-h-dvh">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r border-line bg-card lg:block">
        <Sidebar nav={nav} home={home} />
      </aside>

      {/* Mobile drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <button className="absolute inset-0 bg-ink/40" aria-label="Close menu" onClick={() => setDrawerOpen(false)} />
          <div className="drawer-panel absolute inset-y-0 left-0 w-[min(20rem,85vw)] bg-card shadow-(--shadow-pop)">
            <button onClick={() => setDrawerOpen(false)} className="absolute top-3.5 right-3 rounded-lg p-2 text-muted hover:bg-paper" aria-label="Close menu">
              <X className="size-5" />
            </button>
            <Sidebar nav={nav} home={home} onNavigate={() => setDrawerOpen(false)} />
          </div>
        </div>
      )}

      <div className="lg:pl-64">
        <header className="sticky top-0 z-20 border-b border-line bg-card">
          <div className="flex h-16 items-center gap-2 px-3 sm:px-6">
            <button onClick={() => setDrawerOpen(true)} className="rounded-lg p-2 text-ink-soft hover:bg-paper lg:hidden" aria-label="Open menu">
              <Menu className="size-5" />
            </button>
            <Link to={home} className="lg:hidden">
              <Wordmark />
            </Link>
            <div className="ml-auto flex items-center gap-1 sm:gap-2">
              <NotificationBell />
              <AccountMenu
                user={user}
                settingsPath={nav.settingsPath}
                onLogout={async () => {
                  await logout();
                  navigate('/login');
                }}
              />
            </div>
          </div>
        </header>
        <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
