import { Building2, CornerDownLeft, FileClock, LogOut, Search, ShieldCheck, SunMoon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useState } from "react";
import { useNavigate } from "react-router";
import { useLatestEvents, useMe, useMembers, usePermissions, useSession } from "../api/context";
import { usePeople } from "../pages/audit-list";
import { actionLabel, shortHash } from "../lib/format";
import { useTheme } from "../lib/theme";
import { Modal } from "../ui/dialog";
import { UserAvatar } from "../ui/user-avatar";
import { useStanding } from "../api/v2";
import { allowedNav } from "./nav";
import { useVerify } from "./verify";

interface Command { id: string; group: string; label: string; icon: ReactNode; run: () => void; /** More words to find it by, shown at the end of the line. */ more?: string; /** Found by, but not shown. */ also?: string }

const NEWEST = 100;
const SHOWN = 6;

export function CommandPalette({ onClose, onSwitch, onSignOut }: { onClose: () => void; onSwitch: (id: string) => void; onSignOut: () => void }) {
  const navigate = useNavigate();
  const permissions = usePermissions();
  const standing = useStanding();
  const { organizationId } = useSession();
  const companies = useMe().data?.organizations ?? [];
  const { theme, toggle } = useTheme();
  const verify = useVerify();
  const mayRead = permissions?.has("audit.read") ?? false;
  const members = useMembers().data?.members ?? [];
  const events = useLatestEvents(NEWEST).data ?? [];
  const person = usePeople();
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const listId = useId();

  const commands: Command[] = [
    ...allowedNav(permissions, standing).flatMap(({ items }) => items).map(({ to, label, icon: Icon }) => (
      { id: to, group: "Go to", label, icon: <Icon className="size-4" />, run: () => void navigate(to) })),
    ...(permissions?.has("audit.read") ? [{
      id: "verify", group: "Actions", label: "Verify live chain", icon: <ShieldCheck className="size-4" />,
      run: () => { void navigate("/audit"); verify.run(); },
    }] : []),
    { id: "theme", group: "Actions", label: theme === "light" ? "Switch to dark theme" : "Switch to light theme", icon: <SunMoon className="size-4" />, run: toggle },
    { id: "out", group: "Actions", label: "Sign out", icon: <LogOut className="size-4" />, run: onSignOut },
    ...companies.filter((company) => company.id !== organizationId).map((company) => (
      { id: company.id, group: "Switch tenant", label: company.name, icon: <Building2 className="size-4" />, run: () => onSwitch(company.id) })),
  ];
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  // People and events come up once something is typed. They are searched here, in what the page has already loaded.
  const records: Command[] = words.length === 0 ? [] : [
    ...members.map(({ userId, name, email, avatarUrl }) => ({
      id: userId, group: "People", label: name, more: email, icon: <UserAvatar name={name} url={avatarUrl} size={28} />,
      run: () => void navigate(mayRead ? `/audit?actor=${userId}` : "/team"),
    })),
    ...events.map((event) => ({
      id: event.id, group: `Newest ${NEWEST} events`, label: `#${event.sequence} ${actionLabel(event.action)}`, more: `${person(event)} ${shortHash(event.hash)}`,
      also: `${event.hash} ${event.ip ?? ""} ${event.action}`, icon: <FileClock className="size-4" />, run: () => void navigate(`/audit?event=${event.sequence}`),
    })),
  ];
  const matches = ({ label, group, more = "", also = "" }: Command) => words.every((word) => `${group} ${label} ${more} ${also}`.toLowerCase().includes(word));
  const found = [...commands.filter(matches), ...Object.values(Object.groupBy(records.filter(matches), ({ group }) => group)).flatMap((group) => group!.slice(0, SHOWN))];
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
    <Modal title="Search and commands" hideTitle shape="palette" onClose={onClose}>
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Search className="size-4 shrink-0 text-faint" aria-hidden />
        <input
          data-autofocus role="combobox" aria-expanded aria-controls={listId} aria-label="Search" placeholder={mayRead ? "An event, hash, person or page" : "A person or page"}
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
              {command.icon}<span className="min-w-0 flex-1 truncate font-medium">{command.label}</span>{command.more && <span className="hidden max-w-[45%] truncate text-caption text-faint sm:block">{command.more}</span>}
              {i === active && <CornerDownLeft className="size-3.5 text-faint" aria-hidden />}
            </div>
          </div>
        ))}
        {found.length === 0 && <p className="px-3 py-8 text-center text-cell text-muted">{mayRead ? `Nothing matches among the pages, the people and the ${NEWEST} newest events.` : "Nothing matches. Try a page or a name."}</p>}
      </div>
    </Modal>
  );
}
