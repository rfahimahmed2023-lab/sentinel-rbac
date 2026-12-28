import { ChevronsUpDown, IdCard, KeyRound, Link2, LogOut, Menu as MenuIcon, Plus, Search, X } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useId, useState } from "react";
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useActiveCompany, useApi, useMe, useOwnMembership, usePermissions, useSession } from "../api/context";
import { BrandLogo } from "../brand/brand-logo";
import { RoleBadge } from "../brand/role-badge";
import { formatAgo, formatClock } from "../lib/format";
import { useCountdown, useMediaQuery } from "../lib/hooks";
import { mainRole } from "../lib/permissions";
import { cue } from "../lib/sound";
import { trackSpot } from "../lib/spot";
import { Dot, SLIDE } from "../ui/bits";
import { IconButton } from "../ui/button";
import { Modal } from "../ui/dialog";
import { Menu } from "../ui/menu";
import { Orb } from "../ui/orb";
import { SoundToggle } from "../ui/sound-toggle";
import { ErrorNote } from "../ui/states";
import { ThemeToggle } from "../ui/theme-toggle";
import { UserAvatar } from "../ui/user-avatar";
import { AlertBell } from "./alerts";
import { CommandPalette } from "./command-palette";
import { DemoBar, isSwitch, RoleSwitcher, useDemo } from "./demo";
import type { Rail } from "./nav";
import { isReveal } from "./reveal";
import { useRail } from "./use-rail";
import { explain, useVerify, VerifyProvider } from "./verify";

const revealed = new Set<string>();

export const Shell = () => <VerifyProvider><Frame /></VerifyProvider>;

function Frame() {
  const api = useApi();
  const navigate = useNavigate();
  const { pathname, state, key } = useLocation();
  // Once per visit to the address. Switching company or person builds this frame again at the same one.
  const [reveal] = useState(() => isReveal(state) && !revealed.has(key));
  useEffect(() => { revealed.add(key); }, []); // eslint-disable-line -- the address it opened at
  const demo = useDemo();
  const { rail } = useRail();
  // Changing to someone whose rail does not have the open page leads to where they start.
  const [switchedAt] = useState(() => (isSwitch() ? key : null));
  const misplaced = rail !== undefined && !rail.pages.includes(pathname) && switchedAt === key;
  const [drawer, setDrawer] = useState(false);
  const [palette, setPalette] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // 1280 px and up: the full sidebar. From 768 px: icons only. Below that: just the drawer.
  const full = useMediaQuery("(min-width: 1280px)");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        cue("tick");
        setPalette((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(trackSpot, []);
  useMood();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);

  const attempt = (work: Promise<unknown>) => { setError(null); work.catch(setError); };
  const switchTo = (id: string) => attempt(api.switchCompany(id));
  const signOut = () => attempt(api.signOut());

  return (
    <div className={`flex min-h-dvh ${reveal ? "reveal" : ""}`}>
      <a href="#main" className="sr-only z-50 rounded-control bg-gold px-3 py-2 text-on-gold focus:not-sr-only focus:fixed focus:top-2 focus:left-2">Skip to content</a>
      <aside data-theme="dark" className={`sidebar-rail sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-white/12 text-ink md:flex ${full ? "w-[272px]" : "w-[72px] items-center"}`}>
        <div className={`flex h-[72px] items-center ${full ? "px-6" : ""}`}>
          <Link to="/home" aria-label="Heimdall, go to your start page" className="flex min-h-11 items-center rounded-control transition-opacity duration-150 hover:opacity-85"><BrandLogo size={28} withName={full} /></Link>
        </div>
        <ModeBadge rail={rail} compact={!full} />
        <Navigation compact={!full} onSearch={() => setPalette(true)} />
        <Account compact={!full} onSignOut={signOut} />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 border-b border-line bg-[color-mix(in_srgb,var(--color-canvas)_84%,transparent)] pt-safe backdrop-blur-xl">
          <div className="flex h-16 items-center gap-2 px-safe md:h-[72px] lg:grid lg:grid-cols-[1fr_minmax(280px,440px)_1fr] lg:gap-4">
            <div className="flex min-w-0 flex-1 items-center gap-1 sm:gap-2">
            {!full && <IconButton label="Open navigation" className="-ml-2 md:hidden" onClick={() => setDrawer(true)}><MenuIcon className="size-5" /></IconButton>}
            <CompanySwitcher onSwitch={switchTo} />
            <StepUpPill />
            </div>
            <SearchBar onOpen={() => setPalette(true)} />
            <div className="flex shrink-0 items-center justify-end gap-1 sm:gap-2">{demo && <RoleSwitcher demo={demo} className="max-md:hidden" />}<ChainBadge /><AlertBell /><SoundToggle className="max-sm:hidden" /><ThemeToggle className="max-md:-mr-2" /></div>
          </div>
          {demo && <DemoBar demo={demo} />}
        </header>
        {error !== null && <div className="border-b border-line px-safe py-2"><ErrorNote error={error} /></div>}
        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[1560px] min-w-0 flex-1 px-safe pt-8 pb-safe focus:outline-none md:pt-10 md:pb-16">{misplaced ? <Navigate to={rail.home} replace /> : <Outlet />}</main>
      </div>

      {drawer && (
        <Modal title="Navigation" hideTitle shape="nav" onClose={() => setDrawer(false)}>
          <div className="flex h-14 items-center justify-between pr-2 pl-4">
            <Link to="/home" onClick={() => setDrawer(false)} aria-label="Heimdall, go to your start page" className="flex min-h-11 items-center"><BrandLogo withName /></Link>
            <span className="flex"><SoundToggle /><IconButton label="Close navigation" onClick={() => setDrawer(false)}><X className="size-5" /></IconButton></span>
          </div>
          <ModeBadge rail={rail} compact={false} />
          <Navigation compact={false} onNavigate={() => setDrawer(false)} onSearch={() => { setDrawer(false); setPalette(true); }} />
          <Account compact={false} onSignOut={signOut} />
        </Modal>
      )}
      {palette && <CommandPalette onClose={() => setPalette(false)} onSwitch={(id) => { switchTo(id); void navigate("/home"); }} onSignOut={signOut} />}
    </div>
  );
}

/** The light behind the page turns crimson while the last check says that something was tampered with. */
function useMood() {
  const { check, pending } = useVerify();
  const alert = !pending && check?.result.valid === false;
  useEffect(() => {
    if (!alert) return;
    document.documentElement.dataset.mood = "alert";
    return () => { delete document.documentElement.dataset.mood; };
  }, [alert]);
}

const SHORTCUT = /Mac|iP/.test(navigator.platform) ? "⌘K" : "Ctrl K";

/** Opens the palette. In the middle of the bar where there is room, and in the navigation where there is not. */
function SearchBar({ onOpen }: { onOpen: () => void }) {
  const mayRead = usePermissions()?.has("audit.read");
  const hint = mayRead ? "Search audit logs, hashes, actors..." : "Search pages and people...";
  return (
    <button type="button" onClick={onOpen} aria-keyshortcuts="Meta+K Control+K"
      className="hidden min-h-[42px] w-full items-center gap-3 rounded-full border border-line bg-panel px-4 text-left text-cell font-medium text-faint transition-colors duration-150 hover:border-champagne hover:text-ink lg:flex pointer-coarse:min-h-11">
      <Search className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{hint}</span>
      <kbd aria-hidden className="shrink-0 rounded-[6px] border border-line bg-linen px-1.5 font-mono text-caption text-muted">{SHORTCUT}</kbd>
    </button>
  );
}

/** What the workspace is for this person. A new key for each mode plays the change when the viewer changes. */
function ModeBadge({ rail, compact }: { rail: Rail | undefined; compact: boolean }) {
  if (!rail) return <div className={`skeleton mb-2 h-9 shrink-0 rounded-full! ${compact ? "w-9" : "mx-4 w-44"}`} />;
  const { mode, icon: Icon } = rail;
  const look = "fade-in mb-2 flex h-9 shrink-0 items-center rounded-full border border-gold/35 bg-gold/10 text-gold";
  if (compact) return <span key={mode} role="img" data-testid="mode" aria-label={`Workspace: ${mode}`} title={mode} className={`${look} w-9 justify-center`}><Icon className="size-4" aria-hidden /></span>;
  return <p key={mode} data-testid="mode" className={`${look} mx-4 w-fit gap-2 pr-4 pl-3 text-caption font-semibold tracking-[0.06em] whitespace-nowrap uppercase`}><Icon className="size-4" aria-hidden /><span className="sr-only">Workspace: </span>{mode}</p>;
}

function Navigation({ compact, onNavigate, onSearch }: { compact: boolean; onNavigate?: () => void; onSearch: () => void }) {
  const { nav } = useRail();
  const pill = useId(); // The drawer and the sidebar each slide their own.
  return (
    <nav aria-label="Main" className={`min-h-0 w-full flex-1 overflow-y-auto py-3 ${compact ? "px-3" : "px-4"}`}>
      <button type="button" onClick={onSearch} aria-label="Search" title={compact ? "Search" : undefined}
        className={`control mb-3 flex w-full items-center gap-3 rounded-control text-cell font-medium text-muted hover:bg-hover hover:text-ink lg:hidden ${compact ? "justify-center" : "px-3"}`}>
        <Search className="size-[18px] shrink-0" aria-hidden />{!compact && "Search"}
      </button>
      {nav.map(({ group, items }) => (
        <div key={group} className="mb-6">
          {!compact && <div className="px-3 pb-2 text-caption font-semibold text-faint">{group}</div>}
          {items.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} onClick={onNavigate} aria-label={compact ? label : undefined} title={compact ? label : undefined}
              className={({ isActive }) => `control relative isolate flex items-center gap-3 rounded-control text-cell font-medium transition-colors duration-150 ${compact ? "justify-center" : "px-3"} ${isActive ? "font-semibold text-ink" : "text-muted hover:bg-hover hover:text-ink"}`}>
              {({ isActive }) => <>
                {isActive && <motion.span layoutId={pill} transition={SLIDE} className="absolute inset-0 -z-10 rounded-control border border-white/18 bg-white/12 shadow-[inset_0_1px_0_rgb(255_255_255/0.18),0_6px_18px_rgb(8_12_36/0.26)] before:absolute before:inset-y-2.5 before:left-0 before:w-0.5 before:rounded-full before:bg-champagne" />}
                <Icon className="size-[18px] shrink-0" aria-hidden />{!compact && label}
              </>}
            </NavLink>
          ))}
        </div>
      ))}
    </nav>
  );
}

function Account({ compact, onSignOut }: { compact: boolean; onSignOut: () => void }) {
  const navigate = useNavigate();
  const user = useMe().data?.user;
  const membership = useOwnMembership();
  return (
    <div className="w-full border-t border-white/12 p-3 pb-[max(12px,env(safe-area-inset-bottom))]">
      <Menu label={[user?.name, membership?.roles.map((role) => role.name).join(", "), "your account"].filter(Boolean).join(" ")} up align="left"
        triggerClass={`control flex w-full items-center gap-2.5 rounded-control text-left hover:bg-hover ${compact ? "justify-center" : "px-2 py-1.5"}`}
        trigger={<>
          <UserAvatar name={user?.name ?? "?"} url={user?.avatarUrl} size={38} />
          {!compact && <span className="min-w-0 flex-1"><span className="block truncate text-cell font-semibold">{user?.name ?? "…"}</span>{" "}<span className="block text-caption text-muted">{membership ? <RoleBadge role={mainRole(membership)} /> : user?.email}</span></span>}
        </>}
        items={[
          { label: <><IdCard className="size-4" />Profile & Identity</>, onSelect: () => void navigate("/profile") },
          { label: <><KeyRound className="size-4" />Security & sessions</>, onSelect: () => void navigate("/security") },
          { label: <><LogOut className="size-4" />Sign out</>, onSelect: onSignOut },
        ]} />
    </div>
  );
}

function CompanySwitcher({ onSwitch }: { onSwitch: (id: string) => void }) {
  const navigate = useNavigate();
  const me = useMe().data;
  const active = useActiveCompany();
  if (!me) return <div className="skeleton h-5 w-32" />;
  return (
    <Menu label={`Company: ${active?.name ?? "none selected"}`} align="left"
      triggerClass="control flex max-w-full items-center gap-2 rounded-control px-2 text-body font-semibold hover:bg-hover"
      trigger={<><span className="max-w-[29vw] truncate sm:max-w-[272px]">{active?.name ?? "Choose a company"}</span><ChevronsUpDown className="size-4 shrink-0 text-faint" aria-hidden /></>}
      items={me.organizations.map((company) => ({
        key: company.id, current: company.id === active?.id, onSelect: () => { if (company.id !== active?.id) onSwitch(company.id); },
        label: <><span className="min-w-0 flex-1 truncate">{company.name}</span>{company.id === active?.id && <Dot tone="gold" />}</>,
      }))}
      footer={{ label: <><Plus className="size-4" />Manage companies</>, onSelect: () => void navigate("/tenants") }} />
  );
}

function StepUpPill() {
  const { steppedUpUntil } = useSession();
  const left = useCountdown(steppedUpUntil);
  return left > 0 && (
    <span title="Password confirmed. Protected actions will not ask again until this runs out."
      className="flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-gold/40 px-2.5 text-gold">
      <KeyRound className="size-3.5" aria-hidden /><span className="sr-only">Password confirmed for another</span><span className="data">{formatClock(left)}</span>
    </span>
  );
}

function ChainBadge() {
  const navigate = useNavigate();
  const permissions = usePermissions();
  const { check, pending } = useVerify();
  if (!permissions?.has("audit.read") || check === undefined) return null;
  const { tone, title } = check ? explain(check.result) : { tone: "neutral" as const, title: "Chain not checked" };
  const text = pending ? "Checking chain" : title;
  return (
    <button type="button" onClick={() => void navigate("/audit")} aria-label={`${text}. Open the audit log`} title={check ? `${text}, ${formatAgo(check.checkedAt)}` : text}
      className="control control-square flex shrink-0 items-center justify-center gap-2 rounded-full border border-line bg-panel px-3.5 text-cell font-medium text-muted hover:border-champagne hover:text-ink max-2xl:border-transparent max-2xl:bg-transparent max-2xl:px-2 max-sm:hidden">
      <span className="relative flex">
        {pending ? <Orb size={18} /> : <Link2 className={`size-4 ${{ neutral: "text-faint", gold: "text-gold", verified: "text-verified", threat: "text-threat" }[tone]}`} aria-hidden />}
        {tone === "verified" && !pending && <span className="absolute -top-1 -right-1 flex"><Dot tone="verified" live /></span>}
      </span>
      <span className={`hidden whitespace-nowrap 2xl:inline ${tone === "threat" ? "text-threat" : ""}`}>{text}</span>
    </button>
  );
}
