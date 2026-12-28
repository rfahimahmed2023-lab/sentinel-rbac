/** The corporate identity of a person: their name and photo in this company. HR and Leadership change it, for themselves too. */
import { Trash2, Upload } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { useSetIdentity } from "../api/v2";
import { squarePicture } from "../lib/picture";
import { Button } from "./button";
import { Modal, ModalActions, ModalBody } from "./dialog";
import { Field } from "./field";
import { ErrorNote } from "./states";
import { UserAvatar } from "./user-avatar";

/** Reads a picture from a file. It is cropped and shrunk in the browser, so only a small square ever leaves it. */
export function usePhotoFile(onPhoto: (url: string) => void) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function take(file: File | undefined) {
    if (!file || busy) return;
    setProblem(null);
    setBusy(true);
    try { onPhoto(await squarePicture(file)); } catch (error) { setProblem(error instanceof Error ? error.message : "That did not work."); }
    setBusy(false);
  }
  const field: ReactNode = <input ref={input} type="file" accept="image/*" aria-label="Profile photo" className="sr-only" tabIndex={-1} onChange={(event) => { void take(event.target.files?.[0]); event.target.value = ""; }} />;
  return { busy, problem, field, take, choose: () => input.current?.click(), clear: () => setProblem(null) };
}

export function IdentityDrawer({ person, onClose }: { person: { membershipId: string; name: string; avatarUrl: string | null }; onClose: () => void }) {
  const [name, setName] = useState(person.name);
  const [avatarUrl, setAvatarUrl] = useState(person.avatarUrl);
  const photo = usePhotoFile(setAvatarUrl);
  const save = useSetIdentity(person.membershipId);
  const changes = { ...(name.trim() !== person.name && { name: name.trim() }), ...(avatarUrl !== person.avatarUrl && { avatarUrl }) };
  return (
    <Modal title={`Edit ${person.name}`} shape="drawer" onClose={onClose}>
      <form className="contents" onSubmit={(event) => { event.preventDefault(); save.mutate(changes, { onSuccess: onClose }); }}>
        <ModalBody className="space-y-6">
          <p className="text-muted">This is how everyone in this company sees them. The audit log keeps who changed it, and the name before and after.</p>
          <div className="flex flex-wrap items-center gap-5">
            <UserAvatar name={name.trim() || person.name} url={avatarUrl} size={84} />
            <div className="flex flex-wrap gap-2.5">
              <Button busy={photo.busy} onClick={photo.choose}>{!photo.busy && <Upload className="size-4" aria-hidden />}Upload photo</Button>
              {avatarUrl && <Button look="ghost" onClick={() => { photo.clear(); setAvatarUrl(null); }}><Trash2 className="size-4" aria-hidden />Remove photo</Button>}
            </div>
            {photo.field}
          </div>
          <Field label="Full name" required maxLength={100} autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} />
          <ErrorNote error={photo.problem ? null : save.error}>{photo.problem}</ErrorNote>
        </ModalBody>
        <ModalActions><Button onClick={onClose}>Cancel</Button><Button type="submit" look="primary" busy={save.isPending} disabled={photo.busy || !name.trim() || Object.keys(changes).length === 0}>Save</Button></ModalActions>
      </form>
    </Modal>
  );
}
