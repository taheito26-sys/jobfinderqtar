import type { ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { BookOpen, BriefcaseBusiness, Compass, LayoutDashboard, LogOut, Settings, type LucideIcon } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import NotificationBell from '@/components/NotificationBell';
import InstallPrompt from '@/components/InstallPrompt';
import ProfilePhoto from '@/components/ProfilePhoto';

type Workspace = { name: string; icon: LucideIcon; pages: [string, string][] };
const spaces: Workspace[] = [
  { name: 'Overview', icon: LayoutDashboard, pages: [['/', 'Dashboard']] },
  { name: 'Discover', icon: Compass, pages: [['/jobs', 'Job feed'], ['/market', 'Market insights'], ['/subscriptions', 'Sources & subscriptions']] },
  { name: 'Portfolio', icon: BookOpen, pages: [['/profile', 'Profile'], ['/cv-library', 'CV library'], ['/tailoring', 'Tailoring']] },
  { name: 'Pipeline', icon: BriefcaseBusiness, pages: [['/applications', 'Applications'], ['/follow-up', 'Follow-up'], ['/interview-prep', 'Interview prep']] },
  { name: 'Controls', icon: Settings, pages: [['/settings', 'Settings'], ['/hardline', 'Hardline']] },
];

export default function AppLayout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const { signOut } = useAuth();
  const sectionPath = pathname.startsWith('/sources/') ? '/subscriptions' : pathname;
  const current = spaces.find(space => space.pages.some(([path]) => sectionPath === path || sectionPath.startsWith(path + '/'))) ?? spaces[0];
  return <div data-workspace={current.name} className="studio flex h-dvh flex-col overflow-hidden bg-background lg:flex-row">
    <aside className="hidden w-56 shrink-0 flex-col bg-[#121827] px-4 py-7 text-white lg:flex">
      <Link to="/" className="mb-12 px-3 font-bold text-2xl tracking-tight">FindMeAJob</Link>
      <nav aria-label="Workspaces" className="space-y-2">{spaces.map(({ name, icon: Icon, pages }) =>
        <Link key={name} to={pages[0][0]} aria-current={current.name === name ? 'location' : undefined} className={'flex items-center gap-3 rounded-lg px-4 py-3 text-sm ' + (current.name === name ? 'bg-white font-semibold text-[#142441]' : 'text-white/85 hover:bg-white/10')}>
          <Icon size={18}/>{name}
        </Link>)}</nav>
      <button onClick={signOut} className="mt-auto flex items-center gap-3 px-4 py-3 text-sm"><LogOut size={17}/>Sign out</button>
    </aside>
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="border-b bg-card px-4 pt-3 sm:px-8">
        <div className="flex items-center gap-3"><Link to="/" className="font-serif text-xl lg:hidden">FindMeAJob</Link><span className="hidden font-semibold text-lg lg:inline">{current.name}</span>
          <div className="ml-auto flex items-center gap-2"><Link to="/profile" aria-label="Open profile"><ProfilePhoto size={32}/></Link><NotificationBell/></div><button onClick={signOut} aria-label="Sign out" className="p-3 lg:hidden"><LogOut size={17}/></button></div>
        {current.pages.length > 1 && <nav aria-label={current.name + ' pages'} className="flex gap-5 overflow-x-auto">{current.pages.map(([path,label]) =>
          <NavLink key={path} to={path} end={path === '/'} className={({isActive}) => 'whitespace-nowrap border-b-2 py-3 text-sm ' + (isActive ? 'border-primary font-semibold text-primary' : 'border-transparent text-muted-foreground')}>{label}</NavLink>)}</nav>}
      </header>
      <main key={pathname} className="min-h-0 flex-1 overflow-auto p-4 sm:p-6 xl:p-9"><div className="mx-auto max-w-[96rem]">{children}</div></main>
      <InstallPrompt/>
      <nav aria-label="Mobile workspaces" className="grid shrink-0 grid-cols-5 border-t bg-card pb-[env(safe-area-inset-bottom)] lg:hidden">{spaces.map(({name, icon: Icon, pages}) =>
        <Link key={name} to={pages[0][0]} aria-current={current.name === name ? 'location' : undefined} className={'flex flex-col items-center gap-1 py-2 text-[11px] ' + (name === current.name ? 'bg-accent font-semibold text-accent-foreground' : 'text-muted-foreground')}><Icon size={19}/>{name}</Link>)}</nav>
    </div>
  </div>;
}
