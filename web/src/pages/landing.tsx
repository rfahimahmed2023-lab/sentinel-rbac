import { Check, KeyRound } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import { Link, useLocation } from "react-router";
import { useSession } from "../api/context";
import { PERMISSIONS, type SystemRole } from "../api/types";
import { BrandLogo } from "../brand/brand-logo";
import { BreachSandbox } from "../components/breach-sandbox";
import { RoleInsignia } from "../brand/role-badge";
import { HOME_TITLE } from "../lib/hooks";
import { cue } from "../lib/sound";
import { PERMISSION_INFO, ROLE_GRANTS, ROLE_ORDER } from "../lib/permissions";
import { Aperture } from "../three/aperture";
import { Accent, SLIDE } from "../ui/bits";
import { buttonStyle } from "../ui/button";
import { DemoButton } from "../ui/demo-button";
import { PulseButton } from "../ui/pulse-button";
import { SoundToggle } from "../ui/sound-toggle";
import { ThemeToggle } from "../ui/theme-toggle";
import { type Legal, LegalSheet } from "./legal";

const SECTIONS = [["#breach", "Breach Test"], ["#architecture", "Architecture"], ["#roles", "Roles"], ["#security", "Security"]] as const;
const TALL = "min-h-[52px]! rounded-full! text-body!";
const LARGE = `${TALL} px-7!`;

/** The page in front of the gate. It is the same for everyone, and asks the API for nothing until someone tries to breach it. */
export function LandingPage() {
  useEffect(() => { document.title = HOME_TITLE; }, []);
  const { status } = useSession();
  const { hash } = useLocation();
  // A link from another page, such as "Documentation" on the sign-in page, names a section.
  useEffect(() => { if (hash) document.getElementById(hash.slice(1))?.scrollIntoView?.(); }, [hash]);
  // Someone who is still signed in goes straight in.
  const console = status === "signed-in" ? "/home" : "/login";
  return (
    <div id="top">
      <a href="#main" className="sr-only z-50 rounded-control bg-ink px-4 py-2 text-canvas focus:not-sr-only focus:fixed focus:top-2 focus:left-2">Skip to content</a>
      <PillNav console={console} />
      <main id="main" tabIndex={-1} className="focus:outline-none">
        <Hero console={console} signedIn={status === "signed-in"} />
        <BreachSandbox />
        <Roles />
        <Proofs />
        <section data-theme="dark" data-wall="dark" className="vault mx-3 mb-3 overflow-hidden rounded-[32px] px-6 py-20 text-center md:mx-6 md:py-28">
          <h2 className="mx-auto max-w-[16ch] text-[clamp(34px,4.6vw,60px)] leading-[1.05] tracking-[-0.03em]">Put a watchman at your <Accent>gate.</Accent></h2>
          <p className="mx-auto mt-5 max-w-[46ch] text-muted">Create a workspace and you become its first Owner. Everyone else comes in by invitation.</p>
          <div className="mt-9 flex flex-wrap justify-center gap-3">
            <Link to="/register" className={buttonStyle("primary", LARGE)}>Create Workspace</Link>
            <Link to={console} className={buttonStyle("glass", LARGE)}>Launch Console</Link>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}

/**
 * A bar of glass over the page. It takes the colors of the wall behind it, as the light of the room would do, and a drop of
 * glass follows the cursor, or rests on the section that is in view.
 */
function PillNav({ console }: { console: string }) {
  const [dark, setDark] = useState(false);
  const [section, setSection] = useState<string | null>(null);
  const [under, setUnder] = useState<string | null>(null);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    /** Follows which of the elements touch a thin line across the window, at a height in percent. */
    const touching = (elements: Iterable<Element>, height: number, tell: (found: Element[]) => void) => {
      const found = new Set<Element>();
      const observer = new IntersectionObserver((entries) => {
        for (const { target, isIntersecting } of entries) if (isIntersecting) found.add(target); else found.delete(target);
        tell([...found]);
      }, { rootMargin: `-${height}% 0px -${99 - height}% 0px` });
      for (const element of elements) observer.observe(element);
      return () => observer.disconnect();
    };
    const stops = [
      touching(document.querySelectorAll("[data-wall=dark]"), 4, (found) => setDark(found.length > 0)),
      touching(SECTIONS.flatMap(([to]) => document.querySelector(to) ?? []), 40, (found) => setSection(found[0] ? `#${found[0].id}` : null)),
    ];
    return () => stops.forEach((stop) => stop());
  }, []);
  const at = under ?? section;
  return (
    <header className="fixed inset-x-0 top-0 z-30 flex justify-center px-3 pt-[max(12px,env(safe-area-inset-top))]">
      <nav aria-label="Main" data-theme={dark ? "dark" : undefined} className="liquid-glass flex w-full max-w-[860px] items-center gap-1 rounded-full p-1.5 pl-4 max-[400px]:pl-3">
        <a href="#top" className="mr-auto flex min-h-11 items-center" aria-label="Heimdall, top of the page"><BrandLogo size={30} withName /></a>
        <div className="hidden md:flex" onPointerLeave={() => setUnder(null)}>
          {SECTIONS.map(([to, label]) => (
            <a key={to} href={to} onPointerEnter={() => setUnder(to)} onFocus={() => setUnder(to)} onBlur={() => setUnder(null)} aria-current={section === to ? "location" : undefined}
              className={`relative isolate flex min-h-11 items-center rounded-full px-4 text-cell font-semibold whitespace-nowrap text-ink ${to === "#breach" ? "max-lg:hidden" : ""}`}>
              <AnimatePresence>{at === to && <motion.span layoutId="nav" transition={SLIDE} exit={{ opacity: 0 }} className="liquid-pill-thumb" />}</AnimatePresence>{label}
            </a>
          ))}
        </div>
        <SoundToggle className="rounded-full! text-ink!" />
        <ThemeToggle className="rounded-full! text-ink!" />
        <Link to={console} className={buttonStyle("primary", "min-h-11! rounded-full! px-5! max-[400px]:px-4!")}><span className="max-[400px]:sr-only">Launch </span>Console</Link>
      </nav>
    </header>
  );
}

function Footer() {
  const [sheet, setSheet] = useState<Legal | null>(null);
  const link = "inline-flex min-h-11 items-center px-2 font-medium text-muted transition-colors duration-150 hover:text-ink";
  return (
    <footer className="mx-auto max-w-[1280px] px-safe pt-10 pb-safe text-cell text-muted">
      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 pb-8">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1"><BrandLogo size={30} withName /><span className="font-medium">Designed and built by <span className="font-semibold text-ink">Fahim Ahmed Rafi</span></span></div>
        <nav aria-label="Sections" className="flex flex-wrap gap-x-6">{SECTIONS.map(([to, label]) => <a key={to} href={to} className="flex min-h-11 items-center font-medium hover:text-ink">{label}</a>)}</nav>
      </div>
      <div className="border-t border-line pt-6 pb-4 text-center">
        <p className="font-medium">Heimdall · Zero-Trust Reference Architecture · 2026</p>
        <p className="mt-1"><button type="button" className={link} onClick={() => setSheet("Privacy")}>Privacy</button><span aria-hidden> · </span><button type="button" className={link} onClick={() => setSheet("Terms")}>Terms</button></p>
      </div>
      {sheet && <LegalSheet about={sheet} onClose={() => setSheet(null)} />}
    </footer>
  );
}

/**
 * Unified atmospheric hero: the Bifrost floats inside a soft feathered twilight-and-champagne aura
 * that blends smoothly into the page on both desktop and mobile with zero hard color seams.
 */
function Hero({ console, signedIn }: { console: string; signedIn: boolean }) {
  const [pulse, setPulse] = useState(0);
  const fire = () => setPulse((n) => n + 1);
  return (
    <section className="relative overflow-clip lg:grid lg:min-h-[max(660px,min(100dvh,1100px))] lg:items-center">
      <div className="hero-aura-desktop pointer-events-none hidden lg:absolute lg:inset-0 lg:block" aria-hidden />
      <div className="pointer-events-none relative z-20 mx-auto w-full max-w-[1920px] px-safe pt-32 lg:px-[clamp(28px,4.4vw,96px)]! lg:py-28 *:pointer-events-auto *:w-fit">
        <p className="mb-5 text-caption font-bold tracking-[0.16em] text-brass">ZERO-TRUST ACCESS CONTROL</p>
        <h1 className="text-hero whitespace-nowrap lg:text-[clamp(35px,3.72vw,82px)]"><span className="block">Every Action Verified.</span>{" "}<span className="accent mt-[0.06em] block text-[1.34em]! leading-[1]!">Every Gate Guarded.</span></h1>
        <p className="mt-6 max-w-[42ch] text-[18px] leading-[1.6] font-medium text-muted lg:max-w-[min(42ch,36vw)]">Heimdall gives each company its own roles, members and audit log. Every action is chained to the one before it, so nobody can quietly rewrite history.</p>
        <div className="mt-9 flex max-w-full flex-wrap gap-3 lg:max-w-[44vw]">
          <Link to={console} className={buttonStyle("primary", LARGE)}>Launch Console</Link>
          <Link to="/register" className={buttonStyle("secondary", LARGE)}>Create Workspace</Link>
          {!signedIn && <DemoButton onStart={fire} className={`${TALL} px-4!`} />}
        </div>
        <p className="mt-8 max-w-full text-caption font-semibold tracking-[0.07em] text-faint lg:max-w-[42vw]">ZERO-TRUST REFERENCE ARCHITECTURE · PEP / PDP · <span className="whitespace-nowrap">SHA-256 · RLS</span></p>
      </div>
      {/* Seamless blended aura behind the Bifrost on mobile and desktop — no harsh rectangle cut. */}
      <div className="pointer-events-none relative h-[clamp(420px,112vw,620px)] lg:absolute lg:inset-0 lg:h-auto">
        <div className="hero-aura-mobile absolute inset-0 lg:hidden" aria-hidden />
        <Aperture state="idle" pulse={pulse} beam mode="hero" yaw={0.62} room={0.22} className="absolute! inset-x-0 top-0 bottom-[72px] lg:inset-y-0 lg:right-0 lg:left-[42%]" />
        <div className="pointer-events-auto absolute top-[calc(50%-36px)] left-1/2 z-10 size-[min(44vw,240px)] -translate-1/2 cursor-pointer rounded-full lg:top-1/2 lg:left-[71%] lg:size-[min(17vw,34dvh)]" data-testid="gate-target" onClick={fire} aria-hidden title="Fire Bifrost Pulse" />
        <div className="pointer-events-auto absolute bottom-5 left-1/2 z-20 -translate-x-1/2 text-ink lg:bottom-[max(28px,5dvh)] lg:left-[82.5%] xl:left-[80%]"><PulseButton onFire={fire} /></div>
        <div className="absolute bottom-[max(32px,6dvh)] left-[47%] z-10 hidden flex-col items-start gap-2.5 lg:flex">
          <Pill label="SHA-256 Chain" value="Verified" /><Pill label="Multi-Tenant RLS" value="Active" />
        </div>
        <Lines />
        <span aria-hidden className="data absolute top-1/2 right-2.5 z-10 hidden -translate-y-1/2 tracking-[0.2em] whitespace-nowrap text-ink/45 [writing-mode:vertical-rl] lg:block">HEIMDALL // ZERO TRUST PROTOCOL // ARCHITECTURE</span>
      </div>
    </section>
  );
}

const Pill = ({ label, value }: { label: string; value: string }) => (
  <span className="inline-flex items-center gap-2.5 liquid-glass rounded-full px-4 py-2 text-caption font-medium text-ink">
    <span aria-hidden className="size-2 rounded-full bg-champagne" />{label}: <span className="font-bold">{value}</span>
  </span>
);

/** Fine lines with small labels, as on an instrument. They name what the code does, and measure nothing. */
const Lines = () => (
  <div aria-hidden className="absolute inset-y-0 right-0 hidden w-[17%] text-muted xl:block">
    {[["top-[15%]", "GENESIS", "HEAD"], ["bottom-[25%]", "PREV_HASH", "HASH"]].map(([place, from, to]) => (
      <div key={place} className={`absolute right-[24%] left-[4%] ${place} flex items-center gap-3`}><span className="data">{from}</span><span className="h-px flex-1 bg-gradient-to-r from-line-strong/70 to-champagne/60" /><span className="data">{to}</span></div>
    ))}
  </div>
);

const ROLES: Record<SystemRole, { light: string; tint: string; about: string }> = {
  owner: { light: "#b4690e", tint: "#f0bf6a", about: "Runs the company. The only role that can create Admins or hand over ownership." },
  admin: { light: "#3347b5", tint: "#a9b7ff", about: "Runs the team from day to day, and cannot touch an Owner or another Admin." },
  auditor: { light: "#0f7a57", tint: "#6ee7b7", about: "Sees everything that happened and changes nothing. Made for reviews and compliance." },
  member: { light: "#4b5a70", tint: "#c3cedd", about: "Belongs to the company, and sees who else does. Everything beyond that is granted on purpose." },
};
const nameOf = (role: SystemRole) => role[0]!.toUpperCase() + role.slice(1);

/** Choosing a role changes the light in the room, the word on the wall and the list of what the role may do. */
function Roles() {
  const [role, setRole] = useState<SystemRole>("owner");
  const grants = ROLE_GRANTS[role];
  const guarded = grants.filter((permission) => PERMISSION_INFO[permission].stepUp).length;
  const slide = { initial: { opacity: 0, x: 60 }, animate: { opacity: 1, x: 0 }, exit: { opacity: 0, x: -60 }, transition: { duration: 0.45, ease: [0.2, 0.8, 0.2, 1] } } as const;
  return (
    <section id="roles" data-theme="dark" data-wall="dark" className="role-stage relative isolate mx-3 mt-3 scroll-mt-24 overflow-hidden rounded-[32px] px-5 py-16 md:mx-6 md:mt-6 md:px-12 md:py-24 xl:px-20"
      style={{ "--role": ROLES[role].light, "--tint": ROLES[role].tint } as CSSProperties}>
      <AnimatePresence initial={false} mode="popLayout">
        <motion.div key={role} {...slide} aria-hidden data-testid="watermark" className="pointer-events-none absolute right-[2%] bottom-[-0.14em] -z-10 font-serif text-[clamp(150px,30vw,520px)] leading-none text-ink/[0.07] italic select-none">{nameOf(role)}</motion.div>
      </AnimatePresence>
      <div className="mx-auto max-w-[1360px]">
        <h2 className="max-w-[18ch] text-[clamp(32px,4vw,52px)] leading-[1.08] tracking-[-0.03em]">Four system roles, and <Accent>nothing by default.</Accent></h2>
        <p className="mt-4 max-w-[56ch] text-muted">What a role does not list, the server refuses, and the refusal goes into the log. Inside department silos, the control plane adds four scoped workspace tiers (Member, Admin, Department Admin, Leadership).</p>
        <div className="mt-12 grid gap-10 lg:grid-cols-[minmax(280px,340px)_1fr] lg:gap-20">
          <div role="group" aria-label="Role" className="grid grid-cols-2 gap-3 lg:grid-cols-1">
            {ROLE_ORDER.map((one) => (
              <button key={one} type="button" aria-pressed={one === role} onClick={() => { cue("tick"); setRole(one); }}
                className={`press flex min-h-[76px] flex-col items-start gap-1 rounded-card border p-4 text-left sm:flex-row sm:items-center sm:gap-4 sm:px-5 ${one === role ? "border-[var(--tint)] bg-white/10" : "border-white/12 bg-white/4 hover:bg-white/8"}`}>
                <RoleInsignia role={one} size={26} />
                <span><span className="block font-display text-[19px] leading-tight font-semibold">{nameOf(one)}</span><span className="block text-caption text-muted">{ROLE_GRANTS[one].length} of {PERMISSIONS.length} permissions</span></span>
              </button>
            ))}
          </div>
          <div aria-live="polite" className="lg:min-h-[430px]">
            <h3 className="text-title text-[var(--tint)] transition-colors duration-500">{nameOf(role)}</h3>
            <p className="mt-3 max-w-[54ch] text-[18px] leading-[1.6]">{ROLES[role].about}</p>
            <ul className="mt-9 grid gap-x-12 gap-y-4 xl:grid-cols-2" aria-label={`What ${nameOf(role)} may do`}>
              {grants.map((permission) => (
                <li key={permission} className="flex items-start gap-3">
                  <Check className="mt-1 size-[18px] shrink-0 text-[var(--tint)]" aria-hidden />
                  <span>{PERMISSION_INFO[permission].label}{PERMISSION_INFO[permission].stepUp && <KeyRound className="ml-2 inline size-4 text-gold" aria-label="asks for the password again" />}{PERMISSION_INFO[permission].locked && <span className="block text-caption text-muted">Not available yet. The four roles are fixed for now.</span>}</span>
                </li>
              ))}
            </ul>
            {guarded > 0 && <p className="mt-8 flex items-center gap-2 text-cell text-muted"><KeyRound className="size-4 text-gold" aria-hidden />{guarded} of these ask for the password again.</p>}
          </div>
        </div>
      </div>
    </section>
  );
}

function Proofs() {
  return (
    <div className="mx-auto max-w-[1280px] px-safe py-16 md:py-24">
      <Proof id="architecture" title={<>PostgreSQL <span className="whitespace-nowrap">Row-Level</span> Security</>} code="USING (organization_id = app.current_organization_id())">
        The database itself holds the line between companies. Even a query that forgets to ask “whose rows?” gets only the rows of the company in the token.
      </Proof>
      <Proof title={<>Tamper-Evident <span className="whitespace-nowrap">SHA-256</span> Audit Chain</>} code="hash = SHA-256( previous hash + this event )">
        Change, delete or slip in one event and every hash after it stops adding up. A check recomputes the whole chain and names the first event that is wrong.
      </Proof>
      <Proof id="security" title={<>External HMAC Anchor & <span className="whitespace-nowrap">Zero-Trust</span> Sessions</>} code="HMAC-SHA256( chain, sequence, head hash, time )">
        Signed copies of the newest hash live outside the database, so even rewriting all of it shows. Access tokens last 15 minutes and stay in memory, and a refresh cookie that is used twice ends the session.
      </Proof>
    </div>
  );
}

const Proof = ({ id, title, code, children }: { id?: string; title: ReactNode; code: string; children: ReactNode }) => (
  <section id={id} className="grid scroll-mt-24 gap-x-16 gap-y-5 border-b border-line py-14 last:border-b-0 md:py-20 lg:grid-cols-[5fr_6fr]">
    <h2 className="max-w-[16ch] text-[clamp(28px,3vw,42px)] leading-[1.12] tracking-[-0.025em]">{title}</h2>
    <div><p className="max-w-[58ch] text-[18px] leading-[1.7] font-medium text-muted">{children}</p><code className="data mt-6 inline-block max-w-full rounded-control border border-line bg-panel px-4 py-2.5 [overflow-wrap:anywhere]">{code}</code></div>
  </section>
);
