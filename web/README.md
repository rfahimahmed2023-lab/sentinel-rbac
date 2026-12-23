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
| `src/three/` | The gate (`aperture`), the ledger (`chain`), and the energy shader and metal they use. Each has an SVG version, shown first and wherever 3D is off |
| `src/lib/permissions.ts` | What each permission means, and a copy of the API's rank rule |
| `src/brand/` | Logo, role badges and status animations, with the slots for your own artwork |
| `src/lib/theme.tsx`, `public/theme.js` | The light and dark themes. The second file sets the theme before the first paint |
| `src/styles.css` | Colors of both themes, type scale and radii |

## Pages and themes

| Path | Page | Theme until the person picks one |
| --- | --- | --- |
| `/` | The landing page. It asks the API for nothing | Light |
| `/login`, `/register` and the other pages before sign-in | Sign-in | Light |
| `/overview`, `/tenants`, `/rbac`, `/team`, `/audit`, `/security` | The dashboard. `/members` leads to `/team` | Dark |

A choice made with the sun or moon button applies to every page. Any element with `data-theme="dark"` uses the dark
colors, which is how the dark panels in the light pages work.

The fonts are Syne, Instrument Serif, Plus Jakarta Sans and JetBrains Mono. They are part of the build and are not
loaded from Google, because the Content Security Policy allows no other host. No text is smaller than 14 px.

## The gate

`src/three/fire.ts` holds the timing. The core flares at 0 s, the beam fires at 0.35 s, the blades open at 0.85 s, and
the sequence ends at 1.35 s. A successful sign-in waits for the end before it opens the dashboard. With reduced motion
there is no wait. Registering plays the sequence and then asks the person to check their email, because the API
starts no session until the address is confirmed.

## Your own artwork

Put files with these exact names in `src/brand/art/`. They replace the built-in versions, with no code change. Any that
are missing keep the built-in version.

| File | Used for |
| --- | --- |
| `heimdall-crest.svg` | The logo |
| `role-owner.svg`, `role-admin.svg`, `role-auditor.svg`, `role-member.svg` | The role badges |
| `bifrost-unlock.json` | Signing in |
| `chain-verified.json` | A check that found nothing wrong |
| `tamper-alert.json` | Tampering, and a locked sign-in |
| `metal_brushed_normal.png`, `metal_brushed_roughness.png` | The metal of the 3D gate |

- **SVG** files are shown as images, so they cannot run code. Set their colors in the file.
- **JSON** files come from After Effects with Bodymovin. Use shapes, without expressions or images: the light player
  ignores the first, and the Content Security Policy blocks the second when they are embedded.
- **PNG** files should tile, be square with a side of 512 or 1024 pixels, and have scratches that run sideways. The normal map
  uses the OpenGL direction (green points up).

## 3D, 2D and reduced motion

| Mode | When | What moves |
| --- | --- | --- |
| 3D | By default | Everything |
| 2D | The switch in the top bar, or no WebGL | Only the drawn gate and ledger |
| Reduced | The system asks for reduced motion | Nothing, unless the person switches to 3D |

## Security

- **Tokens** live in one closure in `src/api/client.ts`. They are never in storage, the page or React state. After a
  reload, the `HttpOnly`, `SameSite=Strict` cookie gets a new access token. Browser storage
  holds three display values: `heimdall.view` (2D or 3D), `heimdall.theme`, and `heimdall.boot` (the preloader has played).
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
4. Send unknown paths to `index.html`, so that links such as `/team` work.
5. Send these headers. The first cannot be set from within the page:
   `Content-Security-Policy: frame-ancestors 'none'`, `Strict-Transport-Security: max-age=31536000`,
   `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`.

## Limits that come from the API

- The audit log filters by one exact action and gives no totals. The summary cards count the events that are loaded, and say so.
- A chain check is logged, and a person may run 20 in 10 minutes. Opening the overview runs one, but not again within 5
  minutes of the last. If the limit stops it, the overview shows the latest result in the log.
- A check cannot cover the event that records it, so the newest block of the ledger stays gold after a check.
- Custom roles do not exist yet. The matrix marks `roles.manage` as locked by policy.
