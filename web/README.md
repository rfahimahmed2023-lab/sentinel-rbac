# Heimdall

The browser app for sentinel-rbac: sign-in, companies, roles, members, the audit log with its 3D hash chain, and
sessions. Vite, React, TypeScript, Tailwind CSS, Motion (the current name of Framer Motion) and React Three Fiber.

## Run it

Start the API first (`npm run dev` in the parent folder, on port 3000). Then, here:

```sh
npm install
npm run dev        # http://localhost:5173, the API's APP_ORIGIN
npm test
npm run build      # type check, then dist/
npm run preview    # serves dist/ with the production security headers
```

Open the app at `localhost`, not `127.0.0.1`. The API accepts one origin only.
`VITE_API_URL` is the only setting, and its default is `http://localhost:3000`. Everything named `VITE_*` is
public, so no secret may go there.

## Layout

| Path | Contents |
| --- | --- |
| `src/api/client.ts` | Holds the tokens. Refresh, password check and errors |
| `src/api/context.tsx` | Every query and change, each tied to the active company and a permission |
| `src/auth/` | Sign-in, registration, invitation and reset pages, and the password prompt |
| `src/shell/` | Navigation, company switcher, command palette, chain check |
| `src/pages/` | One file per screen |
| `src/three/` | Aperture and hash chain. Each has a flat version, shown first and wherever 3D is off |
| `src/lib/permissions.ts` | What each permission means, and a copy of the API's rank rule |
| `src/brand/` | Logo, role badges and status animations, with the slots for your own artwork |
| `src/styles.css` | Colors, type scale and radii |

## Your own artwork

Put files with these names in `src/brand/art/`. They replace the built-in drawings, with no code change.

| File | Replaces |
| --- | --- |
| `logo.svg` | The logo |
| `role-owner.svg`, `role-admin.svg`, `role-auditor.svg`, `role-member.svg` | The role badges |
| `verified.json`, `locked.json`, `checking.json` | The status animations. Export from After Effects with Bodymovin, as shapes, without expressions or images |

## Security

- **Tokens** live in one closure in `src/api/client.ts`. They are never in storage, the page or React state. After a
  reload, the `HttpOnly`, `SameSite=Strict` cookie gets a new access token. Local storage holds one display choice, 2D or 3D.
- **One refresh at a time**, across all tabs. Each refresh cookie works once, and reusing one ends the session.
- **Hidden buttons are not the protection.** The API checks every request. The app hides what a role cannot do so that
  people are not misled, and so that it does not fill the audit log with refused requests.
- **Text from people** is always shown as text. Invisible and direction-changing characters are spelled out.
- **Content Security Policy** is part of each build: no inline scripts or styles, no `eval`, and no connection except to the API.
- **Errors** from inside the server show one general sentence. Builds have no source maps.

## Going to production

1. Build with `VITE_API_URL` set to the public HTTPS address of the API. The policy is built from it.
2. Serve the app and the API from the same site, such as `app.example.com` and `api.example.com`. The refresh cookie
   is `SameSite=Strict`, so it is not sent between different sites, and people would be signed out by every reload.
3. Set the API's `APP_ORIGIN` to the address of the app.
4. Send unknown paths to `index.html`, so that links such as `/members` work.
5. Send these headers. The first cannot be set from within the page:
   `Content-Security-Policy: frame-ancestors 'none'`, `Strict-Transport-Security: max-age=31536000`,
   `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`.

## Limits that come from the API

- The audit log filters by one exact action and gives no totals. The summary cards count the events that are loaded, and say so.
- A chain check is logged and limited to 20 in 10 minutes, so it runs only when someone asks. The badge shows the latest result in the log.
- Custom roles do not exist yet. The matrix marks `roles.manage` as not built.
