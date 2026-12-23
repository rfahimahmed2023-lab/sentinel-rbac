import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Plus } from "lucide-react";
import { useApi, useCompanyChange, useMe, useOwnMembership, usePermissions, useSession } from "../api/context";
import type { Company } from "../api/types";
import { RoleBadge } from "../brand/role-badge";
import { usePageTitle } from "../lib/hooks";
import { mainRole } from "../lib/permissions";
import { Accent, Badge, CopyText, PageHeader } from "../ui/bits";
import { Button } from "../ui/button";
import { Modal, ModalActions, ModalBody } from "../ui/dialog";
import { Field } from "../ui/field";
import { Empty, ErrorNote, ErrorPanel, SkeletonRows } from "../ui/states";

export function TenantsPage() {
  usePageTitle("Tenants & realms");
  const { organizationId } = useSession();
  const { data, error, refetch } = useMe();
  const [dialog, setDialog] = useState<"create" | Company | null>(null);
  return (
    <div className="space-y-8 md:space-y-10">
      <PageHeader title={<>Tenants &amp; <Accent>Realms.</Accent></>} actions={<Button look="primary" onClick={() => setDialog("create")}><Plus className="size-4" aria-hidden />New company</Button>}>
        Each company is separate, with its own people, roles and audit chain. You act in one at a time.
      </PageHeader>
      {error && !data ? <ErrorPanel error={error} onRetry={() => void refetch()} /> : !data ? <div className="panel"><SkeletonRows rows={3} /></div>
        : data.organizations.length === 0 ? <div className="panel"><Empty title="You are not in any company">Create one, or open the link in an invitation email.</Empty></div>
        : <ul className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3">{data.organizations.map((company) => <CompanyCard key={company.id} company={company} active={company.id === organizationId} onRename={() => setDialog(company)} />)}</ul>}
      {dialog === "create" ? <CreateDialog onClose={() => setDialog(null)} /> : dialog && <RenameDialog company={dialog} onClose={() => setDialog(null)} />}
    </div>
  );
}

function CompanyCard({ company, active, onRename }: { company: Company; active: boolean; onRename: () => void }) {
  const api = useApi();
  const own = useOwnMembership();
  const permissions = usePermissions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function open() {
    setBusy(true);
    setError(null);
    await api.switchCompany(company.id).catch(setError);
    setBusy(false);
  }
  return (
    <li className={`${active ? "" : "spot"} flex min-h-[176px] min-w-0 flex-col gap-6 rounded-card border bg-panel p-6 shadow-[var(--panel-shadow)] ${active ? "border-gold" : "border-line"}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0"><h2 className="truncate text-section">{company.name}</h2><div className="flex items-center gap-1"><span className="data truncate text-muted">{company.slug}</span><CopyText text={company.id} label="company id" /></div></div>
        {active && <Badge tone="gold">Active</Badge>}
      </div>
      <div className="mt-auto flex min-h-8 items-center justify-between gap-3">
        {active ? <>{own ? <RoleBadge role={mainRole(own)} /> : <span className="skeleton h-4 w-16" />}{permissions?.has("org.manage") && <Button onClick={onRename}>Rename</Button>}</>
          : <Button onClick={() => void open()} busy={busy}>Switch to this company</Button>}
      </div>
      <ErrorNote error={error} />
    </li>
  );
}

const NameForm = ({ title, confirm, initial = "", busy, error, onSubmit, onClose }: { title: string; confirm: string; initial?: string; busy: boolean; error: unknown; onSubmit: (name: string) => void; onClose: () => void }) => {
  const [name, setName] = useState(initial);
  return (
    <Modal title={title} onClose={onClose}>
      <form className="contents" onSubmit={(event: FormEvent) => { event.preventDefault(); onSubmit(name); }}>
        <ModalBody className="space-y-4"><Field label="Company name" required maxLength={100} autoComplete="organization" data-autofocus value={name} onChange={(e) => setName(e.target.value)} /><ErrorNote error={error} /></ModalBody>
        <ModalActions><Button onClick={onClose}>Cancel</Button><Button type="submit" look="primary" busy={busy}>{confirm}</Button></ModalActions>
      </form>
    </Modal>
  );
};

function CreateDialog({ onClose }: { onClose: () => void }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function create(name: string) {
    setBusy(true);
    setError(null);
    try {
      const company = await api.call<Company>("/v1/orgs", { method: "POST", body: { name } });
      onClose();
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      await api.switchCompany(company.id);
    } catch (caught) {
      setError(caught);
      setBusy(false);
    }
  }
  return <NameForm title="New company" confirm="Create company" busy={busy} error={error} onSubmit={(name) => void create(name)} onClose={onClose} />;
}

function RenameDialog({ company, onClose }: { company: Company; onClose: () => void }) {
  const queryClient = useQueryClient();
  const rename = useCompanyChange((api, path, name: string) => api.call(path, { method: "PATCH", body: { name } }), {
    onSuccess: () => { onClose(); return queryClient.invalidateQueries({ queryKey: ["me"] }); },
  });
  return <NameForm title="Rename company" confirm="Rename" initial={company.name} busy={rename.isPending} error={rename.error} onSubmit={(name) => rename.mutate(name)} onClose={onClose} />;
}
