/**
 * Emailed links look like /reset-password#token=… The token is taken out of the address bar at once,
 * so it does not stay in the history, a bookmark or a screenshot, and is kept in memory only.
 */
let token = "";

export function takeLinkToken() {
  const found = /^#token=([\w-]{1,128})$/.exec(location.hash)?.[1];
  if (!found) return;
  token = found;
  history.replaceState(history.state, "", location.pathname + location.search);
}

export const linkToken = () => token;
export const forgetLinkToken = () => { token = ""; };
