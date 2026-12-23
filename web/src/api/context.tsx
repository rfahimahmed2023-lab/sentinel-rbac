import {
  keepPreviousData, QueryClient, useInfiniteQuery, useMutation, type UseMutationOptions, useQuery, useQueryClient,
} from "@tanstack/react-query";
import { createContext, useContext, useSyncExternalStore } from "react";
import { type ApiClient, ApiError } from "./client";
import type {
  AuditEvent, AuditFilters, Company, Invitation, Me, Member, Permission, Role, Session, Severity, Verification,
} from "./types";

export const ApiContext = createContext<ApiClient | null>(null);

export function useApi(): ApiClient {
  const api = useContext(ApiContext);
  if (!api) throw new Error("ApiContext is missing");
  return api;
}

export function useSession() {
  const api = useApi();
  return useSyncExternalStore(api.subscribe, api.getState);
}

export const createQueryClient = () => new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // A refusal stays a refusal, and each one is logged. Only trouble on the way is worth a retry.
      retry: (failures, error) => failures < 2 && error instanceof ApiError && (error.status === 0 || error.status >= 500),
    },
  },
});

/** Every key about a company starts with its id, so nothing carries over after a switch. */
export function useCompany() {
  const api = useApi();
  const { organizationId } = useSession();
  return { api, organizationId, path: `/v1/orgs/${organizationId}`, enabled: organizationId !== null };
}

export function useMe() {
  const api = useApi();
  const { status } = useSession();
  return useQuery({ queryKey: ["me"], queryFn: ({ signal }) => api.call<Me>("/v1/auth/me", { signal }), enabled: status === "signed-in" });
}

export function useActiveCompany(): Company | undefined {
  const { organizationId } = useSession();
  return useMe().data?.organizations.find((company) => company.id === organizationId);
}

/** What the server says this person may do here. Undefined while loading, so check for it before hiding a page. */
export function usePermissions(): ReadonlySet<Permission> | undefined {
  return usePermissionsQuery().data;
}
export function usePermissionsQuery() {
  const { api, organizationId, path, enabled } = useCompany();
  return useQuery({
    queryKey: [organizationId, "permissions"], enabled,
    queryFn: async ({ signal }) =>
      new Set((await api.call<{ permissions: Permission[] }>(`${path}/me/permissions`, { signal })).permissions),
    structuralSharing: false,
  });
}

/** Asking without the permission would be refused and logged, so nothing is sent until it is known. */
const useMay = (permission: Permission) => usePermissions()?.has(permission) ?? false;

export function useRoles() {
  const { api, organizationId, path } = useCompany();
  return useQuery({
    queryKey: [organizationId, "roles"], enabled: useMay("roles.read"),
    queryFn: async ({ signal }) => (await api.call<{ roles: Role[] }>(`${path}/roles`, { signal })).roles,
  });
}

const MEMBER_PAGE = 100;
const MAX_MEMBERS = 1000;

/** Everyone, up to 1,000, so roles can be counted. `more` says that there are others. */
export function useMembers(search = "") {
  const { api, organizationId, path } = useCompany();
  return useQuery({
    queryKey: [organizationId, "members", search], enabled: useMay("members.read"), placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => {
      const members: Member[] = [];
      let after: string | null = null;
      do {
        const query = new URLSearchParams({ limit: String(MEMBER_PAGE), ...(search && { search }), ...(after && { after }) });
        const page: { members: Member[]; next: string | null } = await api.call(`${path}/members?${query}`, { signal });
        members.push(...page.members);
        after = page.next;
      } while (after && members.length < MAX_MEMBERS);
      return { members, more: after !== null };
    },
  });
}

/** The signed-in person's own membership here. */
export function useOwnMembership() {
  const { api, organizationId, path } = useCompany();
  const user = useMe().data?.user;
  return useQuery({
    queryKey: [organizationId, "own-membership", user?.id], enabled: useMay("members.read") && user !== undefined,
    queryFn: async ({ signal }) => {
      const { members } = await api.call<{ members: Member[] }>(
        `${path}/members?${new URLSearchParams({ limit: "100", search: user!.email })}`, { signal });
      return members.find((member) => member.userId === user!.id) ?? null;
    },
  }).data;
}

export function useInvitations() {
  const { api, organizationId, path } = useCompany();
  return useQuery({
    queryKey: [organizationId, "invitations"], enabled: useMay("members.invite"),
    queryFn: async ({ signal }) => (await api.call<{ invitations: Invitation[] }>(`${path}/invitations`, { signal })).invitations,
  });
}

export function useSessions() {
  const api = useApi();
  return useQuery({
    queryKey: ["sessions"], queryFn: async ({ signal }) => (await api.call<{ sessions: Session[] }>("/v1/auth/sessions", { signal })).sessions,
  });
}

export function useHealth() {
  const api = useApi();
  return useQuery({
    queryKey: ["health"], refetchInterval: 30_000, retry: false,
    queryFn: async () => {
      const start = performance.now();
      const ok = await api.open<{ status: string }>("/health").then(({ status }) => status === "ok", () => false);
      return { ok, ms: Math.round(performance.now() - start) };
    },
  });
}

// ---------------------------------------------------------------- Audit log

interface AuditPage { events: AuditEvent[]; next: string | null }

const auditQuery = (filters: AuditFilters, limit: number, cursor?: string | null) => new URLSearchParams(
  Object.entries({ ...filters, limit: String(limit), cursor }).filter((entry): entry is [string, string] => Boolean(entry[1])));

export function useAuditEvents(filters: AuditFilters) {
  const { api, organizationId, path } = useCompany();
  return useInfiniteQuery({
    queryKey: [organizationId, "audit", filters], enabled: useMay("audit.read"),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => api.call<AuditPage>(`${path}/audit-events?${auditQuery(filters, 50, pageParam)}`, { signal }),
    getNextPageParam: (page) => page.next,
  });
}

/** The newest events, for the chain drawing and the overview. */
export function useLatestEvents(limit: number, severity?: Severity) {
  const { api, organizationId, path } = useCompany();
  return useQuery({
    queryKey: [organizationId, "audit-latest", limit, severity], enabled: useMay("audit.read"),
    queryFn: async ({ signal }) => (await api.call<AuditPage>(`${path}/audit-events?${auditQuery({ severity }, limit)}`, { signal })).events,
  });
}

const PAGES_BACK = 10;

/**
 * The events around one sequence number, for showing where the chain broke. The API reads newest first,
 * so this walks back page by page and stops after 1,000 events. Empty when the event is older than that.
 */
export function useEventsAround(sequence: number | null) {
  const { api, organizationId, path } = useCompany();
  return useQuery({
    queryKey: [organizationId, "audit-around", sequence], enabled: useMay("audit.read") && sequence !== null, staleTime: Infinity,
    queryFn: async ({ signal }) => {
      const near: AuditEvent[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < PAGES_BACK; page++) {
        const { events, next }: AuditPage = await api.call<AuditPage>(`${path}/audit-events?${auditQuery({}, 100, cursor)}`, { signal });
        near.push(...events.filter((event) => Math.abs(event.sequence - sequence!) <= 10));
        cursor = next;
        if (!next || events.at(-1)!.sequence <= sequence! - 10) return near;
      }
      return [];
    },
  });
}

export interface CheckResult { result: Verification; checkedAt: string; /** Measured in this browser. Null for a check read from the log. */ ms: number | null }

/** The latest check of this company's chain, by anyone, as recorded in the log. Running one is always the person's choice. */
export function useLastCheck() {
  const { api, organizationId, path } = useCompany();
  return useQuery({
    queryKey: [organizationId, "last-check"], enabled: useMay("audit.read"),
    queryFn: async ({ signal }): Promise<CheckResult | null> => {
      const newest = await Promise.all(["audit.chain_verified", "audit.chain_broken"].map(async (action) =>
        (await api.call<AuditPage>(`${path}/audit-events?${auditQuery({ action }, 1)}`, { signal })).events[0]));
      const event = newest.filter((e) => e !== undefined).sort((a, b) => b.sequence - a.sequence)[0];
      return event ? { result: event.changes as unknown as Verification, checkedAt: event.createdAt, ms: null } : null;
    },
  });
}

const VERIFY = ["verify-chain"];
export function useVerifyChain() {
  const { api, organizationId, path } = useCompany();
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: VERIFY,
    mutationFn: async (): Promise<CheckResult> => {
      const start = performance.now();
      const result = await api.call<Verification>(`${path}/audit-events/verify`, { method: "POST" });
      return { result, checkedAt: new Date().toISOString(), ms: Math.round(performance.now() - start) };
    },
    onSuccess: (check) => {
      queryClient.setQueryData([organizationId, "last-check"], check);
      void queryClient.invalidateQueries({ queryKey: [organizationId, "audit"] });
      void queryClient.invalidateQueries({ queryKey: [organizationId, "audit-latest"] });
    },
  });
}

/** A change to the company. Refreshes everything about it afterwards, also after a failure. */
export function useCompanyChange<Input, Output = void>(
  change: (api: ApiClient, path: string, input: Input) => Promise<Output>,
  options: Omit<UseMutationOptions<Output, Error, Input>, "mutationFn"> = {},
) {
  const { api, organizationId, path } = useCompany();
  const queryClient = useQueryClient();
  return useMutation({
    ...options,
    mutationFn: (input: Input) => change(api, path, input),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [organizationId] }),
  });
}
