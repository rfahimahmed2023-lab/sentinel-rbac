import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef } from "react";
import { Navigate, Outlet, Route, Routes, useLocation, useNavigate } from "react-router";
import type { ApiClient } from "./api/client";
import { ApiContext, useApi, useSession } from "./api/context";
import { AuthLayout, useGate, useGateTime } from "./auth/auth-layout";
import { ForgotPasswordPage, InvitationPage, LoginPage, RegisterPage, ResetPasswordPage, VerifyEmailPage } from "./auth/pages";
import { StepUpProvider } from "./auth/step-up";
import { BrandLogo } from "./brand/brand-logo";
import { MotionProvider } from "./lib/motion";
import { ThemeProvider } from "./lib/theme";
import { AuditPage } from "./pages/audit";
import { DepartmentsPage } from "./pages/departments";
import { JitPage } from "./pages/jit";
import { LandingPage } from "./pages/landing";
import { MembersPage } from "./pages/members";
import { OverviewPage } from "./pages/overview";
import { ProfilePage } from "./pages/profile";
import { RbacPage } from "./pages/rbac";
import { SecurityPage } from "./pages/security";
import { SocPage } from "./pages/soc";
import { TenantsPage } from "./pages/tenants";
import { WorkspacePage } from "./pages/workspace";
import { Preloader } from "./shell/preloader";
import { REVEAL } from "./shell/reveal";
import { Shell } from "./shell/shell";
import { useRail } from "./shell/use-rail";
import { Button } from "./ui/button";
import { Empty } from "./ui/states";

/** Everything except the router, so tests can bring their own. */
export function App({ api, queryClient }: { api: ApiClient; queryClient: QueryClient }) {
  // Whoever signs in next must not see anything of the person before.
  useEffect(() => {
    let last = api.getState().account;
    return api.subscribe(() => {
      const { status, account } = api.getState();
      if (status !== "signed-in" || account !== last) queryClient.clear();
      last = account;
    });
  }, [api, queryClient]);
  return (
    <ApiContext value={api}>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider><MotionProvider><StepUpProvider><Preloader /><Pages /></StepUpProvider></MotionProvider></ThemeProvider>
      </QueryClientProvider>
    </ApiContext>
  );
}

const INVITATION = /^\/(accept-invite|invitation)\/?$/;
const ENTRANCE = /^\/(login|register)\/?$/;
const BEFORE_SIGN_IN = /^\/(login|register|forgot-password|reset-password|verify-email|invitation|accept-invite)\/?$/;

function Pages() {
  const api = useApi();
  const { status } = useSession();
  const { pathname } = useLocation();
  // The start page says the same to everyone, so it waits for nothing.
  if (pathname === "/") return <LandingPage />;
  // Signing in must stay possible to see and to fill in, even while the server does not answer.
  const beforeSignIn = BEFORE_SIGN_IN.test(pathname);
  if (status === "loading" && !ENTRANCE.test(pathname)) return <Centered><BrandLogo size={40} /><span role="status" className="sr-only">Loading</span></Centered>;
  if (status === "unreachable" && !beforeSignIn) {
    return <Centered><Empty title="The server cannot be reached" action={<Button look="primary" onClick={() => void api.restore()}>Try again</Button>}>You may still be signed in. Check your connection.</Empty></Centered>;
  }
  return (
    <Routes>
      <Route element={<AuthLayout />}>
        <Route element={<SignedOutOnly />}>
          <Route path="login" element={<LoginPage />} />
          <Route path="register" element={<RegisterPage />} />
          <Route path="forgot-password" element={<ForgotPasswordPage />} />
        </Route>
        <Route path="verify-email" element={<VerifyEmailPage />} />
        <Route path="reset-password" element={<ResetPasswordPage />} />
        <Route path="accept-invite" element={<InvitationPage />} />
        {/* The address the backend puts in invitation emails. */}
        <Route path="invitation" element={<InvitationPage />} />
      </Route>
      <Route element={<SignedInOnly />}>
        <Route path="home" element={<Home />} />
        <Route path="overview" element={<OverviewPage />} />
        <Route path="tenants" element={<TenantsPage />} />
        <Route path="rbac" element={<RbacPage />} />
        <Route path="team" element={<MembersPage />} />
        <Route path="members" element={<Navigate to="/team" replace />} />
        <Route path="workspace" element={<WorkspacePage />} />
        <Route path="departments" element={<DepartmentsPage />} />
        <Route path="jit" element={<JitPage />} />
        <Route path="soc" element={<SocPage />} />
        <Route path="audit" element={<AuditPage />} />
        <Route path="profile" element={<ProfilePage />} />
        <Route path="security" element={<SecurityPage />} />
        <Route path="*" element={<Empty title="Page not found">Choose a page from the navigation.</Empty>} />
      </Route>
    </Routes>
  );
}

const Centered = ({ children }: { children: ReactNode }) => <div className="flex min-h-dvh items-center justify-center">{children}</div>;

function SignedInOnly() {
  const { status, organizationId, account } = useSession();
  const { pathname } = useLocation();
  if (status !== "signed-in") return <Navigate to="/login" replace />;
  // Someone removed from their company can still pick or create another.
  if (!organizationId && !["/tenants", "/profile", "/security"].includes(pathname)) return <Navigate to="/tenants" replace />;
  // A new key per company and person clears every form, filter and open dialog on a switch.
  return <Shell key={`${organizationId}:${account}`} />;
}

/** The first page of whoever is signed in. It waits until that is known. */
function Home() {
  const { rail } = useRail();
  return rail ? <Navigate to={rail.home} replace /> : <span role="status" className="sr-only">Loading</span>;
}

/** Holds the dashboard back until the gate has fired and opened. */
function SignedOutOnly() {
  const { status } = useSession();
  const gateTime = useGateTime();
  const navigate = useNavigate();
  const { state } = useLocation() as { state: { from?: string } | null };
  // The first answer about the session. Someone who was signed in all along has no gate to wait for.
  const first = useRef(status);
  if (first.current === "loading") first.current = status;
  // Everyone starts on their own first page. Only an invitation goes on where it was left.
  const from = state?.from && INVITATION.test(state.from) ? state.from : "/home";
  useEffect(() => {
    if (status !== "signed-in") return;
    const already = first.current === "signed-in";
    const timer = setTimeout(() => void navigate(from, { replace: true, state: already ? null : REVEAL }), already ? 0 : gateTime);
    return () => clearTimeout(timer);
  }, [status, from, gateTime, navigate]);
  return <Outlet context={useGate()} />;
}
