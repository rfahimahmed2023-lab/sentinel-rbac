import { Compass } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { useApi } from "../api/context";
import { demoAccount, openDemo } from "../lib/demo";
import { useFlat } from "../lib/motion";
import { REVEAL } from "../shell/reveal";
import { GATE_MS } from "../three/fire";
import { Button } from "./button";
import { ErrorNote } from "./states";

/** Signs in to the public demo account with one click. The gate fires while the server answers. */
export function DemoButton({ onStart, className = "" }: { onStart: () => void; className?: string }) {
  const api = useApi();
  const navigate = useNavigate();
  const { still } = useFlat();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  if (!demoAccount()) return null;
  async function enter() {
    setBusy(true);
    setError(null);
    onStart();
    try {
      await Promise.all([openDemo(api), new Promise((resolve) => setTimeout(resolve, still ? 0 : GATE_MS))]);
      await navigate("/overview", { state: REVEAL });
    } catch (caught) {
      setError(caught);
      setBusy(false);
    }
  }
  return (
    <>
      <Button look="ghost" className={className} busy={busy} onClick={() => void enter()}>{!busy && <Compass className="size-[18px] text-gold" aria-hidden />}Explore Live Demo</Button>
      {error !== null && <div className="basis-full"><ErrorNote error={error} /></div>}
    </>
  );
}
