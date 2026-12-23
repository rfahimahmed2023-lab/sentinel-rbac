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

| Setting | Meaning |
| --- | --- |
| `VITE_API_URL` | The API. `http://localhost:3000` if it is not set |
| `VITE_DEMO_EMAIL`, `VITE_DEMO_PASSWORD` | The account behind "Explore Live Demo". The button is hidden if they are not set |

Everything named `VITE_*` is public, so no secret may go there.

### The live demo

Run `npm run demo:seed` once in the parent folder. It fills a local database with the company Bifrost Freight. The button
then signs in as an Auditor, who can look at everything and change nothing. `.env.development` holds the account, and only
`npm run dev` reads that file, so a build has no demo button. Set both values in a build only for a server that exists to be
looked at, and never with a real account: anyone can read them in the page.

## Layout

| Path | Contents |
| --- | --- |
| `src/api/client.ts` | Holds the tokens. Refresh, password check and errors |
| `src/api/context.tsx` | Every query and change, each tied to the active company and a permission |
| `src/auth/` | Sign-in, registration, invitation and reset pages, and the password prompt |
| `src/shell/` | Navigation, company switcher, search and command palette, chain check |
| `src/pages/` | One file per screen |
| `src/three/` | The gate (`aperture`), the audit chain (`chain`), and the light, metal and glass they share. Each has an SVG version, shown first and wherever 3D is off |
| `src/lib/permissions.ts` | What each permission means, and a copy of the API's rank rule |
| `src/lib/tamper.ts` | The tamper simulation of the audit page. It works on copies in the browser |
| `src/lib/picture.ts` | Crops and shrinks a profile photo before it is sent |
| `src/brand/` | Logo, role badges and status animations, with the slots for your own artwork |
| `src/lib/theme.tsx`, `public/theme.js` | The light and dark themes. The second file sets the theme before the first paint |
| `src/styles.css` | Colors of both themes, type scale and radii |

## Pages and themes

| Path | Page |
| --- | --- |
| `/` | The landing page. It asks the API for nothing |
| `/login`, `/register` and the other pages before sign-in | They also open while the API is down, with a note |
| `/overview`, `/tenants`, `/rbac`, `/team`, `/audit`, `/security` | The dashboard. `/members` leads to `/team` |

`/audit?event=42` opens one event and `/audit?actor=<user id>` shows one person's trail.

Every page is light (Warm Alabaster) until someone picks the dark theme with the moon button. Any element with `data-theme="dark"` uses the dark
colors, which is how the dark panels in the light pages work.

The fonts are Syne, Instrument Serif, Plus Jakarta Sans and JetBrains Mono. They are part of the build and are not
loaded from Google, because the Content Security Policy allows no other host. No text is smaller than 14 px.

## The gate

`src/three/fire.ts` holds the timing. The core flares at 0 s, the beam fires at 0.35 s, the blades open at 0.85 s, and
the sequence ends at 1.35 s. A successful sign-in waits for the end before it opens the dashboard. With reduced motion
there is no wait. Registering plays the sequence and then asks the person to check their email, because the API
starts no session until the address is confirmed.

## The audit chain

Each event is a vault core. Its color follows the last real check: green if the check covered it, gold if it came later,
crimson where the chain broke. **Simulate Tamper** is a demonstration. It chains copies of the drawn events with SHA-256 in
the browser, alters one and checks them again. It sends nothing, writes nothing to the audit log, and is off while a real
break is shown.

## Your own artwork

Put files with these exact names in `src/brand/art/`. They replace the built-in versions, with no code change. Any that
are missing keep the built-in version.

| File | Used for |
| --- | --- |
| `heimdall-crest.svg` | The logo. The helmet is there now, so replace the file. The browser tab has its own copy in `public/favicon.svg` |
| `role-owner.svg`, `role-admin.svg`, `role-auditor.svg`, `role-member.svg` | The role badges |
| `bifrost-unlock.json` | Signing in |
| `chain-verified.json` | A check that found nothing wrong |
| `tamper-alert.json` | Tampering, and a locked sign-in |
| `metal_brushed_normal.png`, `metal_brushed_roughness.png` | The metal of the 3D gate and the audit chain |

- **SVG** files are shown as images, so they cannot run code. Set their colors in the file.
- **JSON** files come from After Effects with Bodymovin. Use shapes, without expressions or images: the light player
  ignores the first, and the Content Security Policy blocks the second when they are embedded.
- **PNG** files should tile, be square with a side of 512 or 1024 pixels, and have scratches that run sideways. The normal map
  uses the OpenGL direction (green points up).

## 3D and reduced motion

Everyone gets the 3D drawings. There is no switch. Only three cases use the SVG versions instead: the browser has no WebGL or
loses it, the system asks for reduced motion (then nothing moves), and the audit chain on screens below 768 px.

## Security

- **Tokens** live in one closure in `src/api/client.ts`. They are never in storage, the page or React state. After a
  reload, the `HttpOnly`, `SameSite=Strict` cookie gets a new access token. Browser storage
  holds two display values: `heimdall.theme`, and `heimdall.boot` (the preloader has played).
- **One refresh at a time**, across all tabs. Each refresh cookie works once, and reusing one ends the session.
- **Hidden buttons are not the protection.** The API checks every request. The app hides what a role cannot do so that
  people are not misled, and so that it does not fill the audit log with refused requests.
- **Text from people** is always shown as text. Invisible and direction-changing characters are spelled out.
- **Content Security Policy** is part of each build: no inline scripts or styles, no `eval`, and no connection except to the API.
  `data:` is allowed for images only, because profile photos are embedded.
- **Profile photos** are drawn again as a 256-pixel square before they are sent, which also drops the place and time stored in
  the file. Only embedded WebP, JPEG and PNG pictures are ever shown, never an address on another server.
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

- The audit log filters by one exact action and gives no totals. The number of errors counts the events that are loaded, and says so when there are more.
- A chain check is logged, and a person may run 20 in 10 minutes. Opening the overview runs one, but not again within 5
  minutes of the last. If the limit stops it, the overview shows the latest result in the log.
- A check cannot cover the event that records it, so the newest core of the chain stays gold after a check.
- Custom roles do not exist yet. The matrix marks `roles.manage` as locked by policy.
