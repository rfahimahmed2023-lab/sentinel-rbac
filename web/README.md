# Heimdall

The browser app for sentinel-rbac: sign-in, companies, roles, members, the audit log with its 3D hash chain, and
sessions. Vite, React, TypeScript, Tailwind CSS, Motion (the current name of Framer Motion) and React Three Fiber.

## Run it

Start the API first (`npm run dev` in the parent folder, on port 3000). Then, here:

```sh
npm install
npm run dev        # http://localhost:5173, the API's APP_ORIGIN
npm test
npm run build      # type check of src/ alone, then dist/. `npm run typecheck` covers the tests too
npm run preview    # serves dist/ with the production security headers
```

Open the app at `localhost`, not `127.0.0.1`. The API accepts one origin only.

| Setting | Meaning |
| --- | --- |
| `VITE_API_URL` | The API. `http://localhost:3000` if it is not set |
| `VITE_DEMO_EMAIL`, `VITE_DEMO_PASSWORD` | The account behind "Explore Live Demo". The button is hidden if they are not set |
| `VITE_DEMO_ACCOUNTS` | One demo account for each role, as `owner:<email>,admin:<email>`, all with the password above. They fill the role switcher. Without it there is no switcher |

Everything named `VITE_*` is public, so no secret may go there.

### The live demo

Run `npm run demo:seed` once in the parent folder. It fills a local database with the company Bifrost Freight. The button
then signs in as an Auditor, who can look at everything and change nothing. `.env.development` holds the accounts, and only
`npm run dev` reads that file, so a build has no demo button and no switcher. For a public demo, set the values from
`.env.production.example` in the build, and never a real account: anyone can read them in the page.

On a public server the API marks the demo accounts in each token answer (`demo: true`) and refuses every change they ask for. The app
then sends no such request, asks for no password, and says why. The rules are in
[docs/deploy.md](../docs/deploy.md#7-optional-the-public-live-demo). `GUARD_DEMO=true` in the API's `.env` shows them locally.

- **Viewing as** in the top bar changes to the Owner, the Admin, the Auditor or the Member with one click. Each change is a real
  `POST /v1/auth/login`. The session before it is ended, and everything that was loaded for the last person is dropped.
- **Choose who to look around as** on the sign-in page also lists the v2 personas of the seeded company, from
  [the contract](../docs/V2_API_CONTRACT.md#demo-personas). They appear under **Viewing as** too.
- **Test Unauthorized Action** is there for the Auditor and the Member. It sends an invitation that their role may not send. The
  server answers 403 and records it, and the bell of the Owner, the Admin and the Auditor counts one more alert. This is the only
  place where the app sends a request that it knows will be refused, so the browser console shows that 403.

## Layout

| Path | Contents |
| --- | --- |
| `src/api/client.ts` | Holds the tokens. Refresh, password check and errors |
| `src/api/context.tsx` | Every query and change, each tied to the active company and a permission |
| `src/api/v2.ts`, `src/lib/standing.ts` | The same for the v2 workspace, and what a department and tier may do there |
| `src/components/breach-sandbox.tsx` | “Try to breach Heimdall” on the start page |
| `src/lib/sound.ts` | Four cues, made while they play |
| `src/auth/` | Sign-in, registration, invitation and reset pages, and the password prompt |
| `src/shell/` | Navigation, company switcher, search and command palette, chain check, alert bell, demo switcher |
| `src/pages/` | One file per screen |
| `src/three/` | The gate (`aperture`), the audit chain (`chain`), and the light, metal and glass they share. Each has an SVG version, shown first and wherever 3D is off |
| `src/lib/permissions.ts` | What each permission means, and a copy of the API's rank rule |
| `src/lib/tamper.ts` | The tamper simulation of the audit page. It works on copies in the browser |
| `src/lib/picture.ts` | Crops and shrinks a profile photo before it is sent |
| `src/brand/` | Logo, role badges and status animations, with the slots for your own artwork |
| `src/lib/theme.tsx`, `public/theme.js` | The light and dark themes. The second file sets the theme before the first paint |
| `src/styles.css` | Colors of both themes, type scale and radii |

## Search engines and link previews

`index.html` holds the title, description, canonical link, preview tags, a `SoftwareApplication` description as JSON-LD and a summary
for visitors without JavaScript. `public/` holds `robots.txt`, `sitemap.xml`, the icons and `og-card.jpg` (1200 by 630). The address
`https://heimdall.fahimrafi.dev` is written in these files, and `test/publishing.test.ts` checks that they agree. The JSON-LD is the only
inline script. A browser never runs that type, so the content security policy still allows no inline scripts.

## Pages and themes

| Path | Page |
| --- | --- |
| `/` | The landing page. It asks the API for nothing until someone tries to breach it |
| `/login`, `/register` and the other pages before sign-in | They also open while the API is down, with a note |
| `/overview`, `/tenants`, `/rbac`, `/team`, `/audit`, `/profile`, `/security` | The dashboard. `/members` leads to `/team` |

Signing in always leads to the first page of the person (see below). Only a sign-in that began at an invitation goes back to it. In the
demo, a change to someone whose navigation lacks the open page leads to their first page too.

| Path | v2 page |
| --- | --- |
| `/workspace` | The desk, work items and approvals |
| `/departments` | The records of HR, Finance, IT and the own department. HR's admin and Leadership also place and offboard people here |
| `/jit` | Temporary access to another department |
| `/soc` | Posture, incidents, live decisions and policy exceptions, each for those who may see it |

### Everyone's own navigation

`railOf()` in `src/shell/nav.ts` gives each person only the pages of their day, and the badge under the logo names it. The first line
that fits counts. **Profile** and **Security** are always there.

| Who | Badge | Pages | Starts at |
| --- | --- | --- | --- |
| Leadership, or Owner | Executive Command | All | `/overview` |
| Auditor | Compliance Auditor | Overview, audit log, SOC | `/overview` |
| Department Admin | HR Silo, Finance Silo, IT Security | Workspace, departments, JIT, SOC. HR also has the team | `/workspace` |
| Admin, in the workspace or the console | Team Admin | Overview, workspace, departments, JIT, team | `/overview` |
| Everyone else | Member Desk | Workspace, departments, JIT | `/workspace` |

It tidies and does not guard: a page outside the rail still opens by its address for whoever the server lets in. A page that the server
would refuse is never listed, so Leadership without `audit.read` does not see the audit log. `/home` leads to the first page.

**These pages never ask for what would be refused.** Every request to `/api/v2` is a decision in the company's ledger, and a refused one
can open an incident. `src/lib/standing.ts` copies the rules of the server's decision point, and a test compares the two for every
department, tier and role. The one exception is **Knock anyway** on a locked department, which says what it does.

`/audit?event=42` opens one event and `/audit?actor=<user id>` shows one person's trail.

Every page is light (Warm Alabaster) until someone picks the dark theme with the moon button. Any element with `data-theme="dark"` uses the dark
colors, which is how the dark panels in the light pages work.

The fonts are Syne, Instrument Serif, Plus Jakarta Sans and JetBrains Mono. They are part of the build and are not
loaded from Google, because the Content Security Policy allows no other host. No text is smaller than 14 px.

### Liquid Glass

`.liquid-glass`, `.liquid-pill-track` and `.liquid-pill-thumb` in `src/styles.css` make the clear pills. `Segments` in
`src/ui/bits.tsx` is the row of choices with a thumb that slides on a spring. Browsers without `backdrop-filter`, and people who
ask their system for less transparency, get a solid surface.

### Sound

`src/lib/sound.ts` makes four short cues with the Web Audio API: a lock for sign-in, a low pulse for a refusal, a ping for a chain that
adds up, and a tick for tabs. There are no sound files. Nothing plays before the first click or key, after the speaker button was
pressed, or when the system asks for less motion.

### The alert bell

Everyone with `audit.read` has it. An alert is any event that is a warning, critical, failed or denied. The bell looks through the
100 newest events every 15 seconds, while the page is visible and the access token is fresh, so a page that is left open does
not keep its session alive. The number counts the alerts of the last 24 hours that were not seen since the page was loaded.
**Inspect in 3D Chain** opens the event on the audit page.

### Privacy and Terms

The two sheets in the footer are in `src/pages/legal.tsx`. They describe what the code does. They are not legal advice, so
have them checked before real customers sign up.

## The gate

The gate comes in four versions. Without a `mode` it is the one beside the sign-in form, with six clamps. `mode="hero"` floats over a
ring in the floor of the landing page. `mode="free"` is the same gate without the ring, for the overview. `mode="portal"`, dark glass on a
pedestal, is not in use.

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
| `heimdall-crest.svg` | The logo. The helmet is there now, so replace the file. The browser tab has its own copies in `public/`: `favicon.svg`, `favicon.ico` (16, 32 and 48 px) and `favicon-96.png` for search results |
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
- **New passwords** need 15 characters, an uppercase and a lowercase letter, a number and a special character. `src/ui/field.tsx` ticks
  the rules off, and the API checks them again.
- **Text from people** is always shown as text. Invisible and direction-changing characters are spelled out.
- **Content Security Policy** is part of each build: no inline scripts or styles, no `eval`, and no connection except to the API.
  `data:` is allowed for images only, because profile photos are embedded.
- **Names and photos** are changed by HR and Leadership only, under Department silos or on their own profile, and those of
  Leadership by Leadership alone. Everyone else sees who
  governs them and no control, because a try is a security incident.
- **Profile photos** are drawn again as a 256-pixel square before they are sent, which also drops the place and time stored in
  the file. Only embedded WebP, JPEG and PNG pictures are ever shown, never an address on another server.
- **Errors** from inside the server show one general sentence. Builds have no source maps.

## Going to production

The step-by-step checklist is in [`docs/deploy.md`](../docs/deploy.md). On Vercel, `vercel.json` does points 4 and 5. On another host:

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
