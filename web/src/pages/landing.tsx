import { Check, Fingerprint, KeyRound, Layers } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type CSSProperties, type ReactNode, useState } from "react";
import { Link } from "react-router";
import { useSession } from "../api/context";
import { PERMISSIONS, type SystemRole } from "../api/types";
import { BrandLogo } from "../brand/brand-logo";
import { RoleInsignia } from "../brand/role-badge";
import { usePageTitle } from "../lib/hooks";
import { PERMISSION_INFO, ROLE_GRANTS, ROLE_ORDER } from "../lib/permissions";
import { Aperture } from "../three/aperture";
import { buttonStyle } from "../ui/button";
import { PulseButton } from "../ui/pulse-button";
import { ThemeToggle } from "../ui/theme-toggle";

const SECTIONS = [["#architecture", "Architecture"], ["#roles", "Roles"], ["#security", "Security"]] as const;
const LARGE = "min-h-[52px]! rounded-full! px-7! text-body!";

/** The page in front of the gate. It is the same for everyone and asks the API for nothing. */
export function LandingPage() {
  usePageTitle("Every action verified");
  const { status } = useSession();
  // Someone who is still signed in goes straight in.
  const console = status === "signed-in" ? "/overview" : "/login";
  return (
    <div id="top">
      <a href="#main" className="sr-only z-50 rounded-control bg-ink px-4 py-2 text-canvas focus:not-sr-only focus:fixed focus:top-2 focus:left-2">Skip to content</a>
      <header className="fixed inset-x-0 top-0 z-30 flex justify-center px-3 pt-[max(12px,env(safe-area-inset-top))]">
        <nav aria-label="Main" className="flex w-full max-w-[820px] items-center gap-1 rounded-full border border-line bg-[color-mix(in_srgb,var(--color-panel)_84%,transparent)] p-1.5 pl-5 max-[400px]:pl-3 shadow-float backdrop-blur-xl">
          <a href="#top" className="mr-auto flex min-h-11 items-center" aria-label="Heimdall, top of the page"><BrandLogo size={26} withName /></a>
          {SECTIONS.map(([to, label]) => <a key={to} href={to} className="hidden min-h-11 items-center rounded-full px-4 text-cell font-medium text-muted hover:text-ink md:flex">{label}</a>)}
          <ThemeToggle className="rounded-full!" />
          <Link to={console} className={buttonStyle("primary", "min-h-11! rounded-full! px-5! max-[400px]:px-3!")}>Launch Console</Link>
        </nav>
      </header>
      <main id="main" tabIndex={-1} className="focus:outline-none">
        <Hero console={console} />
        <Roles />
        <Proofs />
        <section data-theme="dark" className="vault mx-3 mb-3 overflow-hidden rounded-[32px] px-6 py-20 text-center md:mx-6 md:py-28">
          <h2 className="mx-auto max-w-[16ch] font-display text-[clamp(34px,4.6vw,60px)] leading-[1.05] font-bold tracking-[-0.03em]">Put a watchman at your gate.</h2>
          <p className="mx-auto mt-5 max-w-[46ch] text-muted">Create a workspace and you become its first Owner. Everyone else comes in by invitation.</p>
          <div className="mt-9 flex flex-wrap justify-center gap-3">
            <Link to="/register" className={buttonStyle("primary", LARGE)}>Create Workspace</Link>
            <Link to={console} className={buttonStyle("glass", LARGE)}>Launch Console</Link>
          </div>
        </section>
      </main>
      <footer className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-x-8 gap-y-3 px-safe py-10 pb-safe text-cell text-muted">
        <BrandLogo size={24} withName />
        <nav aria-label="Sections" className="flex flex-wrap gap-x-6">{SECTIONS.map(([to, label]) => <a key={to} href={to} className="flex min-h-11 items-center hover:text-ink">{label}</a>)}</nav>
      </footer>
    </div>
  );
}

/** Light on the left, a dark pillar on the right, and the gate standing in the wall between them. */
function Hero({ console }: { console: string }) {
  const [pulse, setPulse] = useState(0);
  const fire = () => setPulse((n) => n + 1);
  return (
    <section className="relative overflow-clip lg:grid lg:min-h-[max(680px,min(100dvh,1100px))] lg:items-center">
      <div data-theme="dark" className="vault hidden! lg:absolute! lg:inset-y-0 lg:right-0 lg:block! lg:w-[35%]" aria-hidden />
      <div className="relative z-10 mx-auto w-full max-w-[1760px] px-safe pt-32 pb-6 pointer-events-none lg:px-[clamp(32px,5vw,96px)]! lg:py-28 *:pointer-events-auto">
        <h1 className="max-w-[12ch] text-hero font-bold lg:max-w-[42vw]">
          <span className="block">Every Action</span><span className="serif-line">Verified.</span>
          <span className="block">Every Gate</span><span className="serif-line">Guarded.</span>
        </h1>
        <p className="mt-7 max-w-[40ch] text-[18px] leading-[1.6] text-muted lg:max-w-[min(40ch,36vw)]">Heimdall gives each company its own roles, members and audit log. Every action is chained to the one before it, so nobody can quietly rewrite history.</p>
        <div className="mt-9 flex flex-wrap gap-3 lg:max-w-[38vw]">
          <Link to={console} className={buttonStyle("primary", LARGE)}>Launch Console</Link>
          <Link to="/register" className={buttonStyle("secondary", LARGE)}>Create Workspace</Link>
        </div>
      </div>
      {/* On a phone the wall lies flat: light above, dark below, and the gate across the edge. */}
      <div className="relative h-[clamp(420px,112vw,620px)] lg:absolute lg:inset-0 lg:h-auto">
        <div data-theme="dark" className="vault absolute! inset-x-0 top-[34%] bottom-0 lg:hidden!" aria-hidden />
        <div className="absolute top-[44%] left-1/2 aspect-square w-[min(118vw,600px)] -translate-1/2 lg:top-1/2 lg:left-[65%] lg:w-[min(58vw,112dvh,1000px)]">
          <div className="pedestal" aria-hidden />
          <div className="absolute inset-[17%] z-10 cursor-pointer rounded-full" onClick={fire} aria-hidden title="Fire Bifrost Pulse" />
          <Aperture state="idle" pulse={pulse} room={0.42} className="size-full" />
        </div>
        <div data-theme="dark" className="absolute inset-x-0 bottom-6 z-10 flex justify-center text-ink lg:right-auto lg:bottom-[max(28px,5dvh)] lg:left-[65%] lg:-translate-x-1/2"><PulseButton onFire={fire} /></div>
        <Telemetry icon={Fingerprint} title="SHA-256 Chain" className="top-[17%] right-[2.4vw]">Each event holds the hash of the one before it.</Telemetry>
        <Telemetry icon={Layers} title="Multi-Tenant RLS" className="right-[2.4vw] bottom-[17%]">PostgreSQL keeps each company to its own rows.</Telemetry>
      </div>
    </section>
  );
}

const Telemetry = ({ icon: Icon, title, className, children }: { icon: typeof Layers; title: string; className: string; children: ReactNode }) => (
  <div data-theme="dark" className={`panel absolute! z-10 hidden w-[clamp(190px,15.5vw,250px)] p-4 lg:block ${className}`}>
    <div className="flex items-center gap-2 text-cell font-semibold"><Icon className="size-[18px] shrink-0 text-gold" aria-hidden />{title}</div>
    <p className="mt-1.5 text-caption text-muted">{children}</p>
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
    <section id="roles" data-theme="dark" className="role-stage relative isolate mx-3 mt-3 scroll-mt-24 overflow-hidden rounded-[32px] px-5 py-16 md:mx-6 md:mt-6 md:px-12 md:py-24 xl:px-20"
      style={{ "--role": ROLES[role].light, "--tint": ROLES[role].tint } as CSSProperties}>
      <AnimatePresence initial={false} mode="popLayout">
        <motion.div key={role} {...slide} aria-hidden data-testid="watermark" className="pointer-events-none absolute right-[2%] bottom-[-0.14em] -z-10 font-serif text-[clamp(150px,30vw,520px)] leading-none text-ink/[0.07] italic select-none">{nameOf(role)}</motion.div>
      </AnimatePresence>
      <div className="mx-auto max-w-[1360px]">
        <h2 className="max-w-[18ch] font-display text-[clamp(32px,4vw,52px)] leading-[1.08] font-bold tracking-[-0.03em]">Four roles, and nothing by default.</h2>
        <p className="mt-4 max-w-[52ch] text-muted">What a role does not list, the server refuses, and the refusal goes into the log. Pick one to see exactly what it holds.</p>
        <div className="mt-12 grid gap-10 lg:grid-cols-[minmax(280px,340px)_1fr] lg:gap-20">
          <div role="group" aria-label="Role" className="grid grid-cols-2 gap-3 lg:grid-cols-1">
            {ROLE_ORDER.map((one) => (
              <button key={one} type="button" aria-pressed={one === role} onClick={() => setRole(one)}
                className={`flex min-h-[76px] flex-col items-start gap-1 rounded-card border p-4 text-left transition-colors duration-300 sm:flex-row sm:items-center sm:gap-4 sm:px-5 ${one === role ? "border-[var(--tint)] bg-white/10" : "border-white/12 bg-white/4 hover:bg-white/8"}`}>
                <RoleInsignia role={one} size={26} />
                <span><span className="block font-display text-[19px] leading-tight font-semibold">{nameOf(one)}</span><span className="block text-caption text-muted">{ROLE_GRANTS[one].length} of {PERMISSIONS.length} permissions</span></span>
              </button>
            ))}
          </div>
          <div aria-live="polite" className="lg:min-h-[430px]">
            <h3 className="font-display text-title font-bold text-[var(--tint)] transition-colors duration-500">{nameOf(role)}</h3>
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
    <h2 className="max-w-[16ch] font-display text-[clamp(28px,3vw,42px)] leading-[1.12] font-bold tracking-[-0.025em]">{title}</h2>
    <div><p className="max-w-[58ch] text-[18px] leading-[1.7] text-muted">{children}</p><code className="data mt-6 inline-block max-w-full rounded-control border border-line bg-panel px-4 py-2.5 [overflow-wrap:anywhere]">{code}</code></div>
  </section>
);
