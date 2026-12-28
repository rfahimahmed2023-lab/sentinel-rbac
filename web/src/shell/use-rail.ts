import { usePermissionsQuery, useSession } from "../api/context";
import { useColleagues, useStanding } from "../api/v2";
import { navOf, NO_COMPANY, type Rail, railOf } from "./nav";

const NOTHING: ReadonlySet<never> = new Set<never>();

/** The signed-in person's navigation. The rail is undefined until it is known who they are here, so that no menu has to take a page back. */
export function useRail(): { rail: Rail | undefined; nav: ReturnType<typeof navOf> } {
  const { organizationId } = useSession();
  const permissions = usePermissionsQuery();
  const colleagues = useColleagues();
  const standing = useStanding();
  // If the server cannot say, what is known so far has to do. That is never more than the person has.
  const held = permissions.data ?? (permissions.isError ? NOTHING : undefined);
  const known = held && (standing || colleagues.isError || colleagues.data);
  const rail = !organizationId ? NO_COMPANY : known ? railOf(held, standing) : undefined;
  return { rail, nav: navOf(rail, held, standing) };
}
