/**
 * The queries and changes of the v2 workspace. Every request to /api/v2 is a decision in the company's ledger, and a
 * refused one can open a security incident. So nothing here asks for what `useStanding` says would be refused.
 */
import { type QueryKey, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { cue } from "../lib/sound";
import { type Standing, standingOf } from "../lib/standing";
import { type ApiClient, ApiError } from "./client";
import { useApi, useCompany, usePermissions } from "./context";
import type {
  Approval, Colleague, Department, DepartmentRecord, DeskStatus, Incident, JitRequest, PolicyDecision, PolicyException, Posture, WorkItem,
} from "./types";

export const V2 = "/api/v2";
const MOST = "limit=100";
const MAX_PEOPLE = 1000;

/** `every` looks again while the page is visible. Like the alert bell, it never renews a session that nobody uses. */
function useV2<T>(key: QueryKey, read: (api: ApiClient, signal: AbortSignal) => Promise<T>, { enabled = true, every }: { enabled?: boolean; every?: number } = {}) {
  const { api, organizationId } = useCompany();
  const on = enabled && organizationId !== null;
  const query = useQuery({ queryKey: [organizationId, "v2", ...key], enabled: on, queryFn: ({ signal }) => read(api, signal) });
  const { refetch, isError } = query;
  useEffect(() => {
    // A refusal is logged, so a watch that is refused must stop.
    if (!on || !every || isError) return;
    const timer = setInterval(() => { if (!document.hidden && api.isFresh()) void refetch(); }, every);
    return () => clearInterval(timer);
  }, [api, on, every, isError, refetch]);
  return query;
}
const list = <T>(path: string, name: string) => async (api: ApiClient, signal: AbortSignal) =>
  (await api.call<Record<string, T[]>>(`${V2}${path}`, { signal }))[name]!;

/** Everyone in the company, with their department and tier. */
export const useColleagues = () => useV2(["members"], async (api, signal) => {
  const people: Colleague[] = [];
  let after: string | null = null;
  do {
    const page: { members: Colleague[]; next: string | null } = await api.call(`${V2}/ems/members?${MOST}${after ? `&after=${after}` : ""}`, { signal });
    people.push(...page.members);
    after = page.next;
  } while (after && people.length < MAX_PEOPLE);
  return people;
});

/** Where the signed-in person stands, and what that allows. Undefined while loading. */
export function useStanding(): Standing | undefined {
  const me = useColleagues().data?.find(({ isMe }) => isMe);
  const permissions = usePermissions();
  return useMemo(() => me && permissions && standingOf(me, permissions), [me, permissions]);
}

export const useDesk = () => useV2(["desk"], (api, signal) => api.call<DeskStatus>(`${V2}/ems/desk/status`, { signal }));
export const useWork = () => useV2(["work"], list<WorkItem>(`/ems/work-items?${MOST}`, "workItems"));
export const useApprovals = () => useV2(["approvals"], list<Approval>(`/ems/approvals?${MOST}`, "approvals"), { every: 20_000 });
export const useJit = () => useV2(["jit"], list<JitRequest>(`/jit/requests?${MOST}`, "requests"), { every: 15_000 });
export const useRecords = (of: Department, enabled: boolean) =>
  useV2(["records", of], list<DepartmentRecord>(`/departments/${of}/records?${MOST}`, "records"), { enabled });
export const useExceptions = (enabled: boolean) => useV2(["exceptions"], list<PolicyException>(`/ems/policy-exceptions?${MOST}`, "exceptions"), { enabled });
export const useIncidents = (enabled: boolean) => useV2(["incidents"], list<Incident>(`/soc/incidents?${MOST}`, "incidents"), { enabled, every: 15_000 });
export const usePosture = (enabled: boolean) => useV2(["posture"], (api, signal) => api.call<Posture>(`${V2}/soc/posture`, { signal }), { enabled, every: 15_000 });
export const useDecisions = (enabled: boolean) => useV2(["decisions"], list<PolicyDecision>("/control-plane/decisions?limit=50", "decisions"), { enabled, every: 5_000 });

/** A change in the workspace. Reads everything about it again afterwards, also after a failure: somebody else may have been faster. */
export function useV2Change<Input, Output = unknown>(change: (api: ApiClient, input: Input) => Promise<Output>) {
  const api = useApi();
  const { organizationId } = useCompany();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Input) => change(api, input),
    onError: (error) => { if (isRefusal(error)) cue("deny"); },
    onSettled: () => Promise.all(["v2", "audit", "audit-latest"].map((part) => queryClient.invalidateQueries({ queryKey: [organizationId, part] }))),
  });
}
/** Changes a person's name or photo. Null removes the photo. Names and faces are on every page, so all of it is asked for again. */
export function useSetIdentity(membershipId: string) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { name?: string; avatarUrl?: string | null }) => api.call(`${V2}/ems/members/${membershipId}/identity`, { method: "PATCH", body }),
    onError: (error) => { if (isRefusal(error)) cue("deny"); },
    onSettled: () => queryClient.invalidateQueries(),
  });
}
/** The proxy said no. */
export const isRefusal = (error: unknown) => error instanceof ApiError && error.code === "forbidden";
