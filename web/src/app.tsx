import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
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
import { LandingPage } from "./pages/landing";
import { MembersPage } from "./pages/members";
import { OverviewPage } from "./pages/overview";
import { RbacPage } from "./pages/rbac";
import { SecurityPage } from "./pages/security";
import { TenantsPage } from "./pages/tenants";
import { Preloader } from "./shell/preloader";
import { REVEAL } from "./shell/reveal";
import { Shell } from "./shell/shell";
import { Button } from "./ui/button";
import { Empty } from "./ui/states";

/** Everything except the router, so tests can bring their own. */
export function App({ api, queryClient }: { api: ApiClient; queryClient: QueryClient }) {
  // Whoever signs in next must not see anything of the person before.
  useEffect(() => api.subscribe(() => { if (api.getState().status !== "signed-in") queryClient.clear(); }), [api, queryClient]);
  return (
    <ApiContext value={api}>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider><MotionProvider><StepUpProvider><Preloader /><Pages /></StepUpProvider></MotionProvider></ThemeProvider>
      </QueryClientProvider>
    </ApiContext>
  );
}

function Pages() {
  const api = useApi();
  const { status } = useSession();
  const { pathname } = useLocation();
  // The start page says the same to everyone, so it waits for nothing.
  if (pathname === "/") return <LandingPage />;
  if (status === "loading") return <Centered><BrandLogo size={40} /><span role="status" className="sr-only">Loading</span></Centered>;
  if (status === "unreachable") {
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
        <Route path="overview" element={<OverviewPage />} />
        <Route path="tenants" element={<TenantsPage />} />
        <Route path="rbac" element={<RbacPage />} />
        <Route path="team" element={<MembersPage />} />
        <Route path="members" element={<Navigate to="/team" replace />} />
        <Route path="audit" element={<AuditPage />} />
        <Route path="security" element={<SecurityPage />} />
        <Route path="*" element={<Empty title="Page not found">Choose a page from the navigation.</Empty>} />
      </Route>
    </Routes>
  );
}

const Centered = ({ children }: { children: ReactNode }) => <div className="flex min-h-dvh items-center justify-center">{children}</div>;

function SignedInOnly() {
  const { status, organizationId } = useSession();
  const { pathname, search } = useLocation();
  if (status !== "signed-in") return <Navigate to="/login" replace state={pathname === "/overview" ? null : { from: pathname + search }} />;
  // Someone removed from their company can still pick or create another.
  if (!organizationId && pathname !== "/tenants" && pathname !== "/security") return <Navigate to="/tenants" replace />;
  // A new key per company clears every form, filter and open dialog on a switch.
  return <Shell key={organizationId} />;
}

/** Holds the dashboard back until the gate has fired and opened. */
function SignedOutOnly() {
  const { status } = useSession();
  const gateTime = useGateTime();
  const navigate = useNavigate();
  const { state } = useLocation() as { state: { from?: string } | null };
  const [atStart] = useState(status);
  const from = state?.from ?? "/overview";
  useEffect(() => {
    if (status !== "signed-in") return;
    const timer = setTimeout(() => void navigate(from, { replace: true, state: atStart === "signed-in" ? null : REVEAL }), atStart === "signed-in" ? 0 : gateTime);
    return () => clearTimeout(timer);
  }, [status, from, gateTime, atStart, navigate]);
  return <Outlet context={useGate()} />;
}
