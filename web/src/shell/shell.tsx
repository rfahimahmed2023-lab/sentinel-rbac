import { Box, ChevronsUpDown, KeyRound, Link2, LogOut, Menu as MenuIcon, Plus, Search, X } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useId, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useActiveCompany, useApi, useMe, useOwnMembership, usePermissions, useSession } from "../api/context";
import { BrandLogo } from "../brand/brand-logo";
import { RoleBadge } from "../brand/role-badge";
import { formatAgo, formatClock } from "../lib/format";
import { useCountdown, useMediaQuery } from "../lib/hooks";
import { can3d, useFlat } from "../lib/motion";
import { mainRole } from "../lib/permissions";
import { trackSpot } from "../lib/spot";
import { Dot, SLIDE } from "../ui/bits";
import { IconButton } from "../ui/button";
import { Modal } from "../ui/dialog";
import { Menu } from "../ui/menu";
import { ErrorNote } from "../ui/states";
import { CommandPalette } from "./command-palette";
import { allowedNav } from "./nav";
import { isReveal } from "./reveal";
import { explain, useVerify, VerifyProvider } from "./verify";

export const Shell = () => <VerifyProvider><Frame /></VerifyProvider>;

function Frame() {
  const api = useApi();
  const navigate = useNavigate();
  const { pathname, state } = useLocation();
  const [reveal] = useState(() => isReveal(state));
  const [drawer, setDrawer] = useState(false);
  const [palette, setPalette] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // 1280 px and up: the full sidebar. From 768 px: icons only. Below that: just the drawer.
  const full = useMediaQuery("(min-width: 1280px)");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPalette((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(trackSpot, []);
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);

  const attempt = (work: Promise<unknown>) => { setError(null); work.catch(setError); };
  const switchTo = (id: string) => attempt(api.switchCompany(id));
  const signOut = () => attempt(api.signOut());

  return (
    <div className={`flex min-h-dvh ${reveal ? "reveal" : ""}`}>
      <a href="#main" className="sr-only z-50 rounded-control bg-gold px-3 py-2 text-on-gold focus:not-sr-only focus:fixed focus:top-2 focus:left-2">Skip to content</a>
      <aside className={`sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-line md:flex ${full ? "w-[240px]" : "w-14 items-center"}`}>
        <div className={`flex h-14 items-center ${full ? "px-4" : ""}`}><BrandLogo withName={full} /></div>
        <Navigation compact={!full} />
        <Account compact={!full} onSignOut={signOut} />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 border-b border-line bg-canvas pt-safe">
          <div className="flex h-14 items-center gap-1.5 px-safe sm:gap-2">
            {!full && <IconButton label="Open navigation" className="-ml-2 md:hidden" onClick={() => setDrawer(true)}><MenuIcon className="size-5" /></IconButton>}
            <CompanySwitcher onSwitch={switchTo} />
            <div className="flex-1" />
            <StepUpPill />
            <ChainBadge />
            <button type="button" onClick={() => setPalette(true)}
              className="control control-square flex items-center justify-center gap-2 rounded-control text-muted hover:bg-hover hover:text-ink lg:border lg:border-line lg:px-2.5 lg:hover:border-line-strong">
              <Search className="size-4" aria-hidden />
              <span className="text-cell max-lg:sr-only">Search<span className="sr-only"> commands and pages</span></span>
              <kbd aria-hidden className="hidden rounded-[4px] bg-active px-1 font-mono text-label tracking-normal lg:inline">{/Mac|iP/.test(navigator.platform) ? "⌘K" : "Ctrl K"}</kbd>
            </button>
            <ViewToggle />
          </div>
        </header>
        {error !== null && <div className="border-b border-line px-safe py-2"><ErrorNote error={error} /></div>}
        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[1600px] min-w-0 flex-1 px-safe pt-6 pb-safe focus:outline-none md:pb-10"><Outlet /></main>
      </div>

      {drawer && (
        <Modal title="Navigation" hideTitle shape="nav" onClose={() => setDrawer(false)}>
          <div className="flex h-14 items-center justify-between pr-2 pl-4"><BrandLogo withName /><IconButton label="Close navigation" onClick={() => setDrawer(false)}><X className="size-5" /></IconButton></div>
          <Navigation compact={false} onNavigate={() => setDrawer(false)} />
          <Account compact={false} onSignOut={signOut} />
        </Modal>
      )}
      {palette && <CommandPalette onClose={() => setPalette(false)} onSwitch={(id) => { switchTo(id); void navigate("/"); }} onSignOut={signOut} />}
    </div>
  );
}

function Navigation({ compact, onNavigate }: { compact: boolean; onNavigate?: () => void }) {
  const permissions = usePermissions();
  const pill = useId(); // The drawer and the sidebar each slide their own.
  return (
    <nav aria-label="Main" className={`min-h-0 w-full flex-1 overflow-y-auto py-2 ${compact ? "px-1.5" : "px-2"}`}>
      {allowedNav(permissions).map(({ group, items }) => (
        <div key={group} className="mb-4">
          {!compact && <div className="px-2.5 pb-1 text-label font-medium text-faint uppercase">{group}</div>}
          {items.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} end={to === "/"} onClick={onNavigate} aria-label={compact ? label : undefined} title={compact ? label : undefined}
              className={({ isActive }) => `control relative isolate flex items-center gap-2.5 rounded-control text-cell transition-colors duration-150 ${compact ? "justify-center" : "px-2.5"} ${isActive ? "font-medium text-ink" : "text-muted hover:bg-hover hover:text-ink"}`}>
              {({ isActive }) => <>
                {isActive && <motion.span layoutId={pill} transition={SLIDE} className="absolute inset-0 -z-10 rounded-control bg-active before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-gold" />}
                <Icon className="size-4 shrink-0" aria-hidden />{!compact && label}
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
    <div className="w-full border-t border-line p-2 pb-[max(8px,env(safe-area-inset-bottom))]">
      <Menu label={[user?.name, membership?.roles.map((role) => role.name).join(", "), "your account"].filter(Boolean).join(" ")} up align="left"
        triggerClass={`control flex w-full items-center gap-2.5 rounded-control text-left hover:bg-hover ${compact ? "justify-center" : "px-2 py-1.5"}`}
        trigger={<>
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-active text-caption font-medium before:content-[attr(data-initial)]" aria-hidden data-initial={user?.name.trim()[0]?.toUpperCase() ?? "?"} />
          {!compact && <span className="min-w-0 flex-1"><span className="block truncate text-cell">{user?.name ?? "…"}</span><span className="block text-caption text-muted">{membership ? <RoleBadge role={mainRole(membership)} /> : user?.email}</span></span>}
        </>}
        items={[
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
      triggerClass="control flex max-w-full items-center gap-2 rounded-control px-2 text-body font-medium hover:bg-hover"
      trigger={<><span className="max-w-[34vw] truncate sm:max-w-[240px]">{active?.name ?? "Choose a company"}</span><ChevronsUpDown className="size-3.5 shrink-0 text-faint" aria-hidden /></>}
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
      className="flex h-8 shrink-0 items-center gap-1.5 rounded-control border border-gold/40 px-2 text-gold">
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
      className="control control-square flex shrink-0 items-center justify-center gap-2 rounded-control px-2 text-cell text-muted hover:bg-hover hover:text-ink">
      <span className="relative flex">
        <Link2 className={`size-4 ${{ neutral: "text-faint", gold: "text-gold", verified: "text-verified", threat: "text-threat" }[tone]}`} aria-hidden />
        {tone === "verified" && !pending && <span className="absolute -top-1 -right-1 flex"><Dot tone="verified" live /></span>}
      </span>
      <span className={`hidden lg:inline ${tone === "threat" ? "text-threat" : ""}`}>{text}</span>
    </button>
  );
}

function ViewToggle() {
  const { flat, setFlat } = useFlat();
  if (!can3d()) return null;
  return (
    <button type="button" aria-pressed={flat} aria-label="2D, reduced motion" title={flat ? "Turn on 3D and motion" : "Switch to 2D and reduced motion"} onClick={() => setFlat(!flat)}
      className="control control-square flex shrink-0 items-center justify-center gap-1.5 rounded-control px-2 text-muted hover:bg-hover hover:text-ink">
      <Box className="size-4" aria-hidden /><span className="data w-4">{flat ? "2D" : "3D"}</span>
    </button>
  );
}
