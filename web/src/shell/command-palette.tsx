import { Building2, Box, CornerDownLeft, LogOut, Search, ShieldCheck, SunMoon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useState } from "react";
import { useNavigate } from "react-router";
import { useMe, usePermissions, useSession } from "../api/context";
import { useFlat } from "../lib/motion";
import { useTheme } from "../lib/theme";
import { Modal } from "../ui/dialog";
import { allowedNav } from "./nav";
import { useVerify } from "./verify";

interface Command { id: string; group: string; label: string; icon: ReactNode; run: () => void }

export function CommandPalette({ onClose, onSwitch, onSignOut }: { onClose: () => void; onSwitch: (id: string) => void; onSignOut: () => void }) {
  const navigate = useNavigate();
  const permissions = usePermissions();
  const { organizationId } = useSession();
  const companies = useMe().data?.organizations ?? [];
  const { flat, setFlat } = useFlat();
  const { theme, toggle } = useTheme();
  const verify = useVerify();
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const listId = useId();

  const commands: Command[] = [
    ...allowedNav(permissions).flatMap(({ items }) => items).map(({ to, label, icon: Icon }) => (
      { id: to, group: "Go to", label, icon: <Icon className="size-4" />, run: () => void navigate(to) })),
    ...(permissions?.has("audit.read") ? [{
      id: "verify", group: "Actions", label: "Verify live chain", icon: <ShieldCheck className="size-4" />,
      run: () => { void navigate("/audit"); verify.run(); },
    }] : []),
    { id: "view", group: "Actions", label: flat ? "Turn on 3D and motion" : "Switch to 2D, reduced motion", icon: <Box className="size-4" />, run: () => setFlat(!flat) },
    { id: "theme", group: "Actions", label: theme === "light" ? "Switch to dark theme" : "Switch to light theme", icon: <SunMoon className="size-4" />, run: toggle },
    { id: "out", group: "Actions", label: "Sign out", icon: <LogOut className="size-4" />, run: onSignOut },
    ...companies.filter((company) => company.id !== organizationId).map((company) => (
      { id: company.id, group: "Switch tenant", label: company.name, icon: <Building2 className="size-4" />, run: () => onSwitch(company.id) })),
  ];
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const found = commands.filter(({ label, group }) => words.every((word) => `${group} ${label}`.toLowerCase().includes(word)));
  const active = Math.min(at, found.length - 1);
  useEffect(() => { document.getElementById(`${listId}-${active}`)?.scrollIntoView?.({ block: "nearest" }); }, [active, listId]);

  const choose = (command: Command | undefined) => { if (command) { onClose(); command.run(); } };
  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "ArrowDown") setAt((active + 1) % found.length);
    else if (event.key === "ArrowUp") setAt((active - 1 + found.length) % found.length);
    else if (event.key === "Enter") choose(found[active]);
    else return;
    event.preventDefault();
  }
  return (
    <Modal title="Command palette" hideTitle shape="palette" onClose={onClose}>
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Search className="size-4 shrink-0 text-faint" aria-hidden />
        <input
          data-autofocus role="combobox" aria-expanded aria-controls={listId} aria-label="Search commands" placeholder="Go to a page, switch tenant, verify the chain"
          aria-activedescendant={found.length ? `${listId}-${active}` : undefined} autoComplete="off" spellCheck={false}
          className="h-14 w-full bg-transparent text-body placeholder:text-faint focus:outline-none"
          value={text} onChange={(event) => { setText(event.target.value); setAt(0); }} onKeyDown={onKeyDown}
        />
      </div>
      <div id={listId} role="listbox" aria-label="Commands" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
        {found.map((command, i) => (
          <div key={command.id}>
            {found[i - 1]?.group !== command.group && <div className="px-2.5 pt-2 pb-1 text-caption font-semibold text-faint" role="presentation">{command.group}</div>}
            <div id={`${listId}-${i}`} role="option" aria-selected={i === active} onClick={() => choose(command)} onMouseMove={() => { if (i !== active) setAt(i); }}
              className={`control flex cursor-pointer items-center gap-3 rounded-control px-2.5 text-cell ${i === active ? "bg-active text-ink" : "text-muted"}`}>
              {command.icon}<span className="min-w-0 flex-1 truncate">{command.label}</span>
              {i === active && <CornerDownLeft className="size-3.5 text-faint" aria-hidden />}
            </div>
          </div>
        ))}
        {found.length === 0 && <p className="px-3 py-8 text-center text-cell text-muted">Nothing matches. Try a page name or “verify”.</p>}
      </div>
    </Modal>
  );
}
