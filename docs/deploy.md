# Deploying Heimdall

| Part | Address | Runs on |
| --- | --- | --- |
| Website (`web/`) | `https://heimdall.fahimrafi.dev` | Vercel |
| API (this folder) | `https://api.heimdall.fahimrafi.dev` | Railway or Render, from the `Dockerfile` |
| Database | | Neon, PostgreSQL 18 |
| Audit anchor | | An S3 bucket with Object Lock |
| Email | from `noreply@heimdall.fahimrafi.dev` | Resend |

Do the steps in order. Keep every secret in a password manager and in the settings of the service that needs it, and nowhere else.
Both addresses must stay under `fahimrafi.dev`: the browser sends the sign-in cookie only within one site.

## 1. Database

1. In Neon, create a project with **PostgreSQL 18**, in the region where the API will run.
2. Copy the **direct** connection string, not the pooled one (its host contains `-pooler`).
3. Create two passwords with `openssl rand -hex 32`, one for each role below.
4. Connect with `psql '<direct connection string>'` and run this with your passwords:

   ```sql
   CREATE ROLE sentinel_owner LOGIN PASSWORD '<owner password>' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
   CREATE ROLE sentinel_app   LOGIN PASSWORD '<app password>'   NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
   GRANT sentinel_owner TO CURRENT_USER;
   CREATE DATABASE sentinel OWNER sentinel_owner;
   REVOKE ALL ON DATABASE sentinel FROM PUBLIC;
   GRANT CONNECT ON DATABASE sentinel TO sentinel_app;
   REVOKE sentinel_owner FROM CURRENT_USER;
   ```

   Create the roles with this SQL and not in the Neon console. Roles from the console can bypass row security, and the API refuses to
   start with one.
5. On your computer, in this folder, create the tables:

   ```sh
   MIGRATION_DATABASE_URL='postgresql://sentinel_owner:<owner password>@<direct host>/sentinel?sslmode=verify-full' npm run db:migrate
   ```

Run step 5 again before each deploy that adds a file to `drizzle/`. Never give the owner's address to the API.

## 2. Secrets

Run `openssl rand -base64 32` twice, for `JWT_SECRET` and for `ANCHOR_SECRET`. They must differ, or the API does not start.

- A new `JWT_SECRET` later only ends the current access tokens.
- **Never change `ANCHOR_SECRET`.** Older anchors would no longer verify. Keep a copy that people with access to the database cannot read.

## 3. Audit anchor

In production the API **does not start** without an anchor outside the server. The simplest one is an AWS S3 bucket, ideally in an
account of its own.

1. Create the bucket. Object Lock also switches on versioning:

   ```sh
   aws s3api create-bucket --bucket <bucket> --region eu-central-1 \
     --create-bucket-configuration LocationConstraint=eu-central-1 --object-lock-enabled-for-bucket
   ```

   For `us-east-1`, leave out the `--create-bucket-configuration` part. Leave "Block all public access" on.
2. Create an IAM user with this policy and nothing else, then an access key for it:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       { "Effect": "Allow", "Action": ["s3:PutObject", "s3:PutObjectRetention", "s3:GetObject", "s3:GetObjectVersion"], "Resource": "arn:aws:s3:::<bucket>/anchors/*" },
       { "Effect": "Allow", "Action": "s3:ListBucketVersions", "Resource": "arn:aws:s3:::<bucket>" }
     ]
   }
   ```

Each anchor is locked for `ANCHOR_RETENTION_DAYS`, and nobody can delete it earlier, not even you. Start with 30 until everything
works, then use 365. Cloudflare R2 does not work here, because it does not support the S3 Object Lock headers. The other choice is
`ANCHOR_STORE=webhook`, with a service of your own (see `src/anchor/webhook-store.ts`).

## 4. Email

1. In Resend, add the domain `heimdall.fahimrafi.dev`.
2. In your DNS, add the records it shows, each as **DNS only**. Their names are normally:

   | Type | Name | Purpose |
   | --- | --- | --- |
   | TXT | `resend._domainkey.heimdall` | Signs the emails (DKIM) |
   | MX | `send.heimdall` | Returned emails |
   | TXT | `send.heimdall` | Allowed senders (SPF) |

3. Add a DMARC record as well: TXT, name `_dmarc.heimdall`, value `v=DMARC1; p=quarantine;`
4. When Resend shows the domain as verified, create an API key that may only send, and only from this domain.
5. Leave **click tracking and open tracking off**. Click tracking replaces the links, so the one-time tokens would go through another server.

## 5. API

1. Create a service from this repository, with this folder as its root. Railway and Render find the `Dockerfile` on their own.
2. Set the health check path to `/health`.
3. Set these variables:

   ```sh
   DATABASE_URL=postgresql://sentinel_app:<app password>@<direct host>/sentinel?sslmode=verify-full
   JWT_SECRET=<from step 2>
   ANCHOR_SECRET=<from step 2>
   APP_ORIGIN=https://heimdall.fahimrafi.dev
   PORT=3000
   TRUSTED_PROXIES=1
   ANCHOR_STORE=s3
   ANCHOR_S3_BUCKET=<bucket>
   ANCHOR_RETENTION_DAYS=30
   AWS_REGION=eu-central-1
   AWS_ACCESS_KEY_ID=<from step 3>
   AWS_SECRET_ACCESS_KEY=<from step 3>
   MAIL_TRANSPORT=resend
   RESEND_API_KEY=<from step 4>
   MAIL_FROM=Heimdall <noreply@heimdall.fahimrafi.dev>
   ```

   The image sets `NODE_ENV=production` itself. If something is missing or unsafe, the API stops at once, and its log names the setting.
4. Add the domain `api.heimdall.fahimrafi.dev` with port 3000, and add the DNS records that the host shows, as **DNS only**.
5. `curl -i https://api.heimdall.fahimrafi.dev/health` must answer `{"status":"ok"}`.

## 6. Website

1. In Vercel, import the repository and set the **Root Directory** to `web`. `web/vercel.json` holds the build settings, the
   rewrite and the security headers.
2. Under Environment Variables, for Production, set `VITE_API_URL=https://api.heimdall.fahimrafi.dev`.
3. Add the domain `heimdall.fahimrafi.dev` and the CNAME that Vercel shows, as **DNS only**. Then deploy.

If the address of the API ever changes, change it in `VITE_API_URL` and in `web/vercel.json`. Preview deployments at other addresses
show the pages but cannot sign in, because the API accepts only `APP_ORIGIN`.

## 7. Optional: the public live demo

The demo has ten accounts, eight with a password that everyone knows ([list](V2_API_CONTRACT.md#demo-personas)). Two things keep that safe: the seed refuses to run
here until you ask for it, and the API treats these accounts differently from all others (`guardDemo` in `src/auth/service.ts`).

1. In a shell of the API service (`railway ssh`, or the Shell tab on Render):

   ```sh
   ALLOW_PUBLIC_DEMO=true node dist/seed-demo.js
   ```

   Do not add the flag to the variables of the service. Run the same command again to restore the accounts, should you ever need to.
2. In Vercel, set the three `VITE_DEMO_*` variables from `web/.env.production.example`, then deploy again. Without them the website has
   no "Explore Live Demo" button.

What the API does for every account that ends in `@heimdall.example`:

| | On a public server |
| --- | --- |
| Look around as any of them, in the console and in the v2 workspace | Yes, with the real permissions of each role, department and tier |
| Clock in, change work, submit, decide, place, offboard, work on incidents | Refused and logged |
| Check the chain, create an anchor, export the log | Yes, within the usual limits |
| Invite, change roles, suspend, remove, transfer ownership, rename, create a company | Refused and logged |
| Change a name, a photo or the password, sign out other visitors | Refused and logged |
| Emails to a demo account, for example "Forgot password" | Never sent |
| IP address of a visitor | Not in the audit log, the export or the device list. Only the limits on requests keep it, for up to 30 days |
| Browser of a visitor | Only its kind, such as Chrome on macOS |
| Wrong passwords | Slow down the address they come from. They never lock the account for the other visitors |

It is always on when `NODE_ENV` is `production` or `APP_ORIGIN` is not on localhost. To see it on your own machine, start the API with
`GUARD_DEMO=true` in `.env`. Without it, the demo accounts on your machine can do everything their role allows.

## 8. Check it

- [ ] **The address of the visitor.** Register an account of your own (the demo masks addresses) and open Security & Sessions. "This device" must show your own public IP address. If it shows
      another one, raise `TRUSTED_PROXIES` by 1, deploy and sign in again, until it is right. Railway and Render can have more than
      one proxy in front of the API (Render users report 3). With a number that is too low, all visitors count as one, and a few wrong
      passwords lock everyone out. With a number that is too high, anyone can fake their address.
- [ ] Register with a real address. The email arrives, not in the spam folder, and its link opens `/verify-email` and signs you in.
- [ ] Reset the password of that account, and invite a second address.
- [ ] Reload the page. You stay signed in.
- [ ] On the overview, choose **Create Anchor**, then **Re-verify Chain**. The text must say that the events match the external anchor.
- [ ] In the S3 console, the new object under `anchors/` shows a retention date, and deleting that version is refused.
- [ ] The log of the API shows `Job anchor` every 15 minutes, with `mismatch`, `untrusted` and `unavailable` at 0. Set an alert for
      the word `ALERT`.
- [ ] If the demo is on: open it, switch through the four roles, and try to remove a member. The page must say that changes are switched
      off, and your visit in the audit log must have no IP address.
- [ ] The Privacy and Terms texts, the trust line and the company name are true.

## 9. Let Google find it

The page may be indexed as soon as it is online. `web/index.html` holds the title, description, canonical link, link preview and the
data for search engines. `web/public/` holds `robots.txt`, `sitemap.xml`, the icons and the preview picture `og-card.jpg`.

1. In [Google Search Console](https://search.google.com/search-console), add the property `https://heimdall.fahimrafi.dev` and confirm it with the
   DNS record it shows. If `fahimrafi.dev` is already there as a domain property, it covers this address too.
2. Under Sitemaps, submit `https://heimdall.fahimrafi.dev/sitemap.xml`. Under URL inspection, enter the start page and choose
   **Request indexing**.
3. Link to Heimdall from `fahimrafi.dev`. A link from a site that Google already knows helps more than any tag.
4. Check the data with the [Rich Results Test](https://search.google.com/test/rich-results) and the preview by sending yourself the link.
   Google shows a rich result for software only with real ratings, so expect a note that they are missing. Do not invent any.

If the address ever changes, change it in `web/index.html`, `web/public/robots.txt` and `web/public/sitemap.xml`. A test compares them.
