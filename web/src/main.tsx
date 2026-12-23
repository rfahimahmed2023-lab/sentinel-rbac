import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { createApiClient } from "./api/client";
import { createQueryClient } from "./api/context";
import { App } from "./app";
import { takeLinkToken } from "./lib/link-token";
import "./styles.css";

takeLinkToken();
// Another emailed link opened in this tab only changes the part after #, which does not reload by itself.
window.addEventListener("hashchange", () => { if (location.hash.startsWith("#token=")) location.reload(); });

const api = createApiClient((import.meta.env.VITE_API_URL || "http://localhost:3000").replace(/\/+$/, ""));
void api.restore();

createRoot(document.getElementById("root")!).render(
  <StrictMode><BrowserRouter><App api={api} queryClient={createQueryClient()} /></BrowserRouter></StrictMode>,
);
