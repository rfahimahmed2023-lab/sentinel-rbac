import type { BreachScenario, BreachVerdict, TokenResponse } from "./types";

export interface LoginMfaChallenge {
  mfaRequired: true;
  mfaToken: string;
  challengeId: string;
  challenge: string;
  rpId: string;
  rpName: string;
  user: { id: string; name: string; displayName: string };
  allowCredentials: string[];
}

/** A failure with a message that is safe to show. Nothing else from the server ever reaches the page. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(message);
  }
}

/** The person closed the password prompt. Not an error worth showing. */
export class StepUpCancelled extends Error {}

export const unreachable = () =>
  new ApiError(0, "unreachable", "The server cannot be reached. Check your connection and try again.");

export type SessionStatus = "loading" | "signed-out" | "signed-in" | "unreachable";
export interface SessionState {
  status: SessionStatus;
  organizationId: string | null;
  /** Goes up with each sign-in on this page, so that a different person in the same company starts from nothing. */
  account: number;
  /** A shared account of the public demo. It can look at everything and change nothing. */
  demo: boolean;
  /** When the password check stops covering dangerous actions, in milliseconds since 1970. */
  steppedUpUntil: number | null;
}

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  /** Ask for the password first, instead of being refused and leaving a denial in the audit log. */
  stepUp?: boolean;
  /** Fresh hardware biometric verification token for ultra-sensitive actions such as deleting a company. */
  biometricToken?: string;
  /** Send it although the server is known to refuse it. Only "Test Unauthorized Action" does. */
  expectRefusal?: boolean;
  signal?: AbortSignal | undefined;
}

type TabMessage = "signed-in" | "signed-out" | "switched";
export type ApiClient = ReturnType<typeof createApiClient>;

/** What the server lets a demo account do besides looking. It decides again by itself. Asking for more would only fill its log. */
const DEMO_MAY = /\/(audit-events\/(verify|anchor|export)|control-plane\/simulate|step-up|switch-organization)$/;
const demoRefusal = () =>
  new ApiError(403, "demo_account", "Many people share this demo account, so it can look at everything but change nothing. In your own workspace this works.");

/** Renew a little early, so a token does not expire on its way to the server. */
const EARLY_MS = 20_000;

/**
 * Holds the access and step-up tokens in this closure and nowhere else. They are never written to
 * storage, the DOM or the state below, and are gone when the tab closes or reloads. A reload gets a
 * new access token with the HttpOnly refresh cookie, which scripts cannot read.
 */
export function createApiClient(baseUrl: string) {
  let access: { token: string; expiresAt: number } | null = null;
  let stepUp: { token: string; expiresAt: number } | null = null;
  let state: SessionState = { status: "loading", organizationId: null, account: 0, demo: false, steppedUpUntil: null };
  let refreshing: Promise<void> | null = null;
  let askForPassword: (() => Promise<void>) | null = null;
  const listeners = new Set<() => void>();
  // Tells other tabs that something changed. Never carries a token.
  const tabs = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("heimdall");

  function setState(next: Partial<SessionState>) {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  }

  function accept({ accessToken, expiresIn, organizationId, demo }: TokenResponse) {
    access = { token: accessToken, expiresAt: Date.now() + expiresIn * 1000 };
    // The server ties the password check to one company.
    if (organizationId !== state.organizationId) stepUp = null;
    setState({ status: "signed-in", organizationId, demo: demo === true, steppedUpUntil: stepUp?.expiresAt ?? null });
  }

  function forget() {
    access = stepUp = null;
    setState({ status: "signed-out", organizationId: null, demo: false, steppedUpUntil: null });
  }

  async function send(path: string, { method = "GET", body, signal }: RequestOptions, headers: Record<string, string> = {}, keepalive = false) {
    let response: Response;
    try {
      response = await fetch(baseUrl + path, {
        method, credentials: "include", cache: "no-store", redirect: "error", keepalive,
        headers: { ...headers, ...(body !== undefined && { "Content-Type": "application/json" }) },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        ...(signal && { signal }),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw unreachable();
    }
    if (response.ok) return response;

    const { error } = (await response.json().catch(() => ({}))) as { error?: { code?: unknown; message?: unknown } };
    const known = response.status < 500 && typeof error?.code === "string" && typeof error.message === "string";
    throw new ApiError(
      response.status,
      typeof error?.code === "string" ? error.code : "unexpected",
      known || error?.code === "took_too_long" || error?.code === "anchor_unavailable"
        ? String(error!.message) : "Something went wrong on the server. Try again.",
      Number(response.headers.get("Retry-After")) || null,
    );
  }

  const read = async <T>(response: Response): Promise<T> =>
    (response.status === 204 ? undefined : await response.json()) as T;

  /**
   * Swaps the refresh cookie for a new access token. Each cookie works once, and using an old one
   * ends the session, so only one refresh may run at a time across all tabs. `keepalive` lets it
   * finish when the page is closed or reloaded halfway, so the new cookie is not lost.
   */
  function refresh(): Promise<void> {
    const work = async () => {
      try {
        accept(await read<TokenResponse>(await send("/v1/auth/refresh", { method: "POST" }, {}, true)));
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) forget();
        else if (!access) setState({ status: "unreachable" });
        throw error;
      }
    };
    refreshing ??= ("locks" in navigator ? navigator.locks.request("heimdall-refresh", work) as Promise<void> : work())
      .finally(() => { refreshing = null; });
    return refreshing;
  }

  async function freshAccessToken(): Promise<string> {
    if (!access || access.expiresAt - EARLY_MS < Date.now()) await refresh();
    return access!.token;
  }

  const stepUpToken = () => (stepUp && stepUp.expiresAt > Date.now() ? stepUp.token : null);

  async function authorized(path: string, options: RequestOptions): Promise<Response> {
    const { organizationId: company, account } = state;
    if (state.demo && (options.method ?? "GET") !== "GET" && !DEMO_MAY.test(path) && !options.expectRefusal) throw demoRefusal();
    const attempt = async () => {
      const token = await freshAccessToken();
      // A request that one person started must never be sent for the next one.
      if (state.account !== account) throw new ApiError(409, "account_changed", "You signed in as someone else. Try again.");
      // Another tab may have switched company. The old path would be refused and logged as a denial. A v2 path does not even
      // name a company, so the change would be made in the wrong one.
      if (/^\/(v1\/orgs|api\/v2)\//.test(path) && state.organizationId !== company) {
        throw new ApiError(409, "company_changed", "You switched company in another tab. Try again.");
      }
      const proof = options.stepUp ? stepUpToken() : null;
      return send(path, options, {
        Authorization: `Bearer ${token}`,
        ...(proof && { "X-Step-Up-Token": proof }),
        ...(options.biometricToken && { "X-Biometric-Token": options.biometricToken }),
      });
    };
    try {
      if (options.stepUp && !stepUpToken()) await askForPassword?.();
      return await attempt();
    } catch (error) {
      if (!(error instanceof ApiError) || state.account !== account) throw error;
      if (error.code === "not_signed_in" && access) {
        await refresh();
        return attempt();
      }
      if (error.code === "step_up_required" && askForPassword) {
        stepUp = null;
        setState({ steppedUpUntil: null });
        options = { ...options, stepUp: true };
        await askForPassword();
        return attempt();
      }
      throw error;
    }
  }

  tabs?.addEventListener("message", ({ data }: MessageEvent<TabMessage>) => {
    if (data === "signed-out") return forget();
    if (data === "signed-in") {
      // Perhaps as someone else, so nothing from before may stay on screen.
      access = stepUp = null;
      setState({ status: "loading", organizationId: null, account: state.account + 1, demo: false, steppedUpUntil: null });
    }
    refresh().catch(() => undefined);
  });

  async function signInWith(path: string, body: unknown) {
    const tokens = await read<TokenResponse>(await send(path, { method: "POST", body }));
    // The password check of the person before does not count for this one.
    stepUp = null;
    state = { ...state, account: state.account + 1 };
    accept(tokens);
    tabs?.postMessage("signed-in" satisfies TabMessage);
  }

  /** Ends the session that an access token belongs to, without the cookie, which is already someone else's. */
  async function endSessionOf(token: string) {
    const headers = { Authorization: `Bearer ${token}` };
    const { sessions } = await read<{ sessions: { id: string; current: boolean }[] }>(await send("/v1/auth/sessions", {}, headers));
    const own = sessions.find(({ current }) => current);
    if (own) await send(`/v1/auth/sessions/${own.id}`, { method: "DELETE" }, headers);
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Called when an action needs the password. It resolves once `confirmPassword` has succeeded. */
    onPasswordNeeded(ask: (() => Promise<void>) | null) { askForPassword = ask; },

    restore: () => refresh().catch(() => undefined),
    async signIn(body: { email: string; password: string }): Promise<LoginMfaChallenge | void> {
      const result = await read<TokenResponse | LoginMfaChallenge>(await send("/v1/auth/login", { method: "POST", body }));
      if ("mfaRequired" in result) return result;
      stepUp = null;
      state = { ...state, account: state.account + 1 };
      accept(result);
      tabs?.postMessage("signed-in" satisfies TabMessage);
    },
    completeBiometricLogin: (body: {
      mfaToken: string;
      challengeId: string;
      credentialId: string;
      clientDataJSON: string;
      authenticatorData: string;
      signature: string;
    }) => signInWith("/v1/auth/login/biometric", body),
    completeRecoveryLogin: (body: { mfaToken: string; code: string }) =>
      signInWith("/v1/auth/login/recovery", body),
    /** Signs in as someone else in one step. If that fails, the person before stays signed in. */
    async switchAccount(body: { email: string; password: string }) {
      // A refresh that is still on its way would put the old cookie back.
      await refreshing?.catch(() => undefined);
      const before = access?.token;
      await signInWith("/v1/auth/login", body);
      if (before) await endSessionOf(before).catch(() => undefined);
    },
    /** Whether a request can go out without renewing the session. Background work must not keep an unattended session alive. */
    isFresh: () => access !== null && access.expiresAt - EARLY_MS > Date.now(),
    verifyEmail: (body: { token: string; password: string }) => signInWith("/v1/auth/verify-email", body),
    async signOut() {
      await send("/v1/auth/logout", { method: "POST" });
      forget();
      tabs?.postMessage("signed-out" satisfies TabMessage);
    },
    async switchCompany(organizationId: string) {
      accept(await read<TokenResponse>(await authorized("/v1/auth/switch-organization", { method: "POST", body: { organizationId } })));
      tabs?.postMessage("switched" satisfies TabMessage);
    },
    async confirmPassword(password: string) {
      const { stepUpToken: token, expiresIn } = await read<{ stepUpToken: string; expiresIn: number }>(
        await authorized("/v1/auth/step-up", { method: "POST", body: { password } }));
      stepUp = { token, expiresAt: Date.now() + expiresIn * 1000 };
      setState({ steppedUpUntil: stepUp.expiresAt });
    },
    /** For the few calls that work without an account. */
    open: async <T = void>(path: string, body?: unknown) =>
      read<T>(await send(path, body === undefined ? {} : { method: "POST", body })),
    /** One attack from the public sandbox. It needs no account, and the server writes nothing. */
    breach: async (scenario: BreachScenario) => read<BreachVerdict>(await send("/api/v2/public/breach-demo", { method: "POST", body: { scenario } })),
    call: async <T = void>(path: string, options: RequestOptions = {}) => read<T>(await authorized(path, options)),
    /** The whole response, for downloads. */
    download: (path: string, options: RequestOptions) => authorized(path, options),
  };
}
