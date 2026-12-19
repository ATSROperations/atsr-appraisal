# ATSR Appraisal

Internal web app for annual appraisals. Version 3.1, December 2026.

Each person fills in their own part without seeing anyone else's. The parts are only put side by side at review.

| Who | What they do | What they can see |
|---|---|---|
| Employee | Self-assessment: rates themselves 1 to 5 on 10 statements with a comment on each, plus 5 written questions. Enters no KPI numbers. | Only their own self-assessment. After the appraisal is final, the final scorecard and their manager's ratings next to their own. |
| Manager | The measured scorecard (KPI numbers from the records), plus the same 10 statements and 5 questions about the employee | Only the evaluation they are giving. The self-assessment appears after the reviewer releases it. |
| Peer (optional) | A few written questions, not scored | Only their own answers |
| Reviewer (owner or admin, the CEO) | Compares the employee's ratings with the manager's, speaks with the manager, then releases | Each form once it is submitted (never drafts), peer feedback, private reviewer notes |

Stages: **Collecting** (forms being filled in) → **In review** (manager's evaluation submitted) → **Ready for talk** (reviewer has released the
self-assessment to the manager) → **Final** (after the appraisal talk).

- The final score comes from the measured scorecard only. The 1 to 5 ratings are not scored: they show where the employee and the
  manager agree and where they differ (2 or more points apart is flagged). The statements, the scale and the written questions are in
  `public/rules.js` (`RATED`, `RATING_SCALE`, `OPEN`).
- After release the manager can make final changes; the evaluation as first given
  (blind) is kept and shown to the reviewer next to any change.
- If the reviewer is also the manager (the CEO appraising a direct report), they stay blind until they have submitted their own evaluation.
  An owner or admin who is the manager but not the reviewer never gets review power on that appraisal.
- Dates per appraisal, worked back from the appraisal talk and editable: self-assessment opens 30 days before, the three forms are due
  14 days before, review and release by 3 days before. "Waiting on you" on the home page shows each person what is due and flags overdue items.
  Deadlines do not lock anything: a late form is accepted and marked Late. There are no email reminders (the app has no mail server).
- Scoring is unchanged (v2, agreed with the CEO, Nov 2026): **Output 50%**, **Quality 30%**, **Timeliness 20%**, each a % of target met.
  A part with no data is left out and the others reweighted (Output is required). Pass mark 70%. A conduct breach or more than 2 no-shows
  means not successful. Fee increase = final score × 10%, rounded to one decimal. Below the pass mark: re-evaluate in 3 months.
  Settings are in `public/calc.js` (`SETTINGS`).
- Access levels: **Owner** and **Admin** set up appraisals, review, release and fill in the fee. **Team member** does their own
  self-assessment, evaluates their direct reports and gives peer feedback, and sees nothing else. CEO notes on the fee are owner and admin only.
- The rules for who can see and do what are in one file, `public/rules.js`, and are enforced by the server.
- Saves automatically. Print or save PDF from any scorecard. Light and dark mode. Works on phones.

## What changed

**3.1.1, December 2026**
- Team members can be deleted (Team > Edit > Delete), unless they have appraisals; those are turned off instead so their history stays.
- A form can no longer be saved twice by double-clicking, and the database refuses two team members on one sign-in account.

**3.1, December 2026**
- The self-assessment is now 1 to 5 ratings and written answers. Employees no longer enter KPI numbers; only the manager does.
- The manager answers the same statements and questions about the employee, and the two are shown side by side.
- Added a Cloudflare version (Workers + D1) next to the Hetzner one.

**3.0, December 2026** (CEO feedback)
- Employees sign in and do a self-assessment. Managers evaluate without seeing it.
- New review step: the reviewer compares both, then releases the self-assessment to the manager before the talk.
- Optional peer feedback (written, not scored, reviewer only).
- Deadlines for each form and for the review, with a "Waiting on you" list.
- Access level "Manager" is replaced by "Team member". Who manages whom is set per person on the Team page.
- Appraisals are created by an owner or admin only.

**2.0, November 2026**: scoring changed to Output, Quality and Timeliness measured from records. Attendance and attitude are no longer scored.

**Upgrading from 2.0:** copy the new files over the old ones and restart (see "Updating later"). The database upgrades itself on first start
and keeps a copy of the old one next to it as `appraisal.db.before-v3`. Existing appraisals keep their scores: the person who created each
one becomes its manager and the owner becomes its reviewer. Existing "Manager" sign-ins become "Team member".

## Two ways to host it

The same app runs in two places. Use one for real data, not both: each has its own database.

- **Cloudflare** (Workers + D1): deploys straight from this GitHub repo, no server access needed. Files: `worker/index.js`, `wrangler.jsonc`.
- **Hetzner** (Node.js + SQLite behind Nginx): `server.js`, `deploy/`. Steps further down.

## Cloudflare (about 10 minutes)

1. Cloudflare dashboard > **Workers & Pages** > **Create** > **Import a repository** > choose `atsr-appraisal`.
   If the repo is not listed, click the link to configure the Cloudflare GitHub app and give it access to this repo.
2. Leave the build command empty. Deploy command: `npx wrangler deploy`. Click **Deploy**.
   The first deploy creates the D1 database `atsr-appraisal` and connects it.
3. Open the Worker > **Settings** > **Variables and Secrets** > **Add**, type **Secret**:
   - `OWNER_INITIAL_PASSWORD`: a password of your choice (10+ characters). It works once, to create the owner account.
   - `AUTH_PEPPER` (optional but recommended): a long random text. Set it now and never change it.
4. Open the address shown on the Worker (ends in `.workers.dev`). Sign in with `operations@atsrpl.com.au` and the
   initial password. You are asked to set your own password; the initial one stops working.
5. Custom address (optional): Worker > **Settings** > **Domains & Routes** > **Add** > Custom domain. This needs the
   domain's DNS to be on Cloudflare. Otherwise use the `.workers.dev` address.

Updating: change the files in GitHub. Cloudflare redeploys by itself. The data is not touched.

If the first deploy stops at the database step: Cloudflare > **Storage & Databases** > **D1** > **Create**, name it
`atsr-appraisal`, copy its ID, add `"database_id": "<the ID>"` next to `"database_name"` in `wrangler.jsonc`, and commit.

Lost owner password: D1 > `atsr-appraisal` > Console, run `UPDATE users SET pass_hash = 'reset' WHERE access = 'owner';`
then sign in with `OWNER_INITIAL_PASSWORD` again.

Sign-in details: passwords are hashed with PBKDF2 (50,000 rounds, per-user salt, plus `AUTH_PEPPER`). Ten failed sign-ins
from one address lock it out for 15 minutes. Backups: D1 keeps point-in-time recovery (Time Travel), 7 days on the free
plan and 30 days on Workers Paid. The owner can also download a full backup any time: **Users > Download backup**.

## Moving from Cloudflare to Hetzner

Everyone keeps their sign-in, password and appraisals. Takes about 10 minutes once the Hetzner server is set up.

1. **Ashiqur:** set up the Hetzner server with the steps below, but **skip step 4** (creating the owner). The accounts come from the backup.
2. Pick a quiet time. Anything entered on Cloudflare after the backup is not moved, so ask everyone to stop using it until the new link is shared.
3. **Owner, on Cloudflare:** Users > **Download backup**. Send the file to Ashiqur privately (it holds every appraisal and fee).
4. **Ashiqur, on the server:**
   ```
   sudo systemctl stop atsr-appraisal
   cd /opt/atsr-appraisal
   sudo -u atsr-appraisal env DB_PATH=/opt/atsr-appraisal/data/appraisal.db node scripts/import-backup.js /path/to/atsr-appraisal-backup.json
   sudo systemctl start atsr-appraisal
   ```
   Then delete the backup file from the server. If `AUTH_PEPPER` was set on Cloudflare, put the same value in `.env` as `AUTH_PEPPER=...`
   before starting, or the moved passwords will not work.
5. **Owner:** sign in at the new address and check the appraisals are there. Then share the new link with the team.
6. Delete the Worker on Cloudflare (Settings > Danger zone) once everyone is on the new link.

The import refuses to run on a database that already has data, so it cannot overwrite anything by mistake. To overwrite on purpose,
add `--replace`; it keeps a copy of the old database first.

## Hetzner

Same setup as the QA audit app: Node.js behind Nginx with a SQLite database, on ATSR's Hetzner server.

## Deploy on the Hetzner server (about 20 minutes)

Needs someone with server access (Faisal or Ashiqur). Assumes Ubuntu with Nginx already installed (it is, for the audit app).

1. **DNS.** In GoDaddy, add an A record: `appraisal` pointing to the Hetzner server IP.
2. **Node.js 20 or newer** (skip if `node -v` already shows 20+):
   ```
   curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
   sudo apt-get install -y nodejs sqlite3 build-essential
   ```
3. **Copy the app** to `/opt/atsr-appraisal` (upload the zip, then):
   ```
   sudo mkdir -p /opt/atsr-appraisal
   sudo unzip atsr-appraisal.zip -d /opt/
   cd /opt/atsr-appraisal
   sudo npm ci --omit=dev
   sudo cp .env.example .env
   sudo useradd --system --home /opt/atsr-appraisal atsr-appraisal
   sudo mkdir -p data && sudo chown -R atsr-appraisal:atsr-appraisal /opt/atsr-appraisal/data
   ```
4. **Create the owner account** (prints a temporary password; you set your own at first sign-in):
   ```
   sudo -u atsr-appraisal env DB_PATH=/opt/atsr-appraisal/data/appraisal.db node scripts/create-user.js operations@atsrpl.com.au "Rikuo Koizumi" owner
   ```
5. **Run it as a service:**
   ```
   sudo cp deploy/atsr-appraisal.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now atsr-appraisal
   sudo systemctl status atsr-appraisal
   ```
6. **Nginx and HTTPS:**
   ```
   sudo cp deploy/nginx-appraisal.conf /etc/nginx/sites-available/appraisal.atsrpl.com.au
   sudo ln -s /etc/nginx/sites-available/appraisal.atsrpl.com.au /etc/nginx/sites-enabled/
   sudo nginx -t && sudo systemctl reload nginx
   sudo certbot --nginx -d appraisal.atsrpl.com.au
   ```
7. **Backups:** `sudo chmod +x deploy/backup.sh`, then `sudo crontab -e` and add
   `15 2 * * * /opt/atsr-appraisal/deploy/backup.sh` (daily copy, 30 days kept, in `/var/backups/atsr-appraisal`).
8. Open https://appraisal.atsrpl.com.au and sign in.

If port 3100 is already used on the server, change `PORT` in `.env` and in the Nginx file.

## Updating later

Upload the new files over `/opt/atsr-appraisal` (never overwrite `data/` or `.env`), then:
```
cd /opt/atsr-appraisal && sudo npm ci --omit=dev && sudo systemctl restart atsr-appraisal
```

## First use

1. Sign in as owner and set your password.
2. **Users:** add a sign-in for everyone taking part. Hassan as Admin; managers and employees as Team member.
   Give each person the temporary password shown on screen.
3. **Team:** add each person being appraised, link their sign-in account, and choose their manager.
4. **Appraisals → New appraisal:** pick the person, manager and reviewer, the appraisal talk date (the other dates fill in
   themselves), a starting KPI list, and any peers.
5. Check the KPI list. Only the manager fills it in, and it locks when the manager submits.
6. Each person signs in and sees what is due under "Waiting on you".
7. When the manager's evaluation is in, the reviewer opens the appraisal, compares, speaks with the manager, and presses Release.
8. After the appraisal talk, the manager or the reviewer presses Finalise. The employee can then see the final scorecard.

## Lost owner password

On the server: `sudo -u atsr-appraisal env DB_PATH=/opt/atsr-appraisal/data/appraisal.db node scripts/create-user.js operations@atsrpl.com.au "Rikuo Koizumi" owner`
(resets it and prints a new temporary password).

## Checks

`npm test` runs the scoring against the worked cases from the Excel scorecard, then walks a full appraisal through a
throwaway server and database to prove who can see what at each stage (`scripts/flow-checks.js`).
`npm run test:cloudflare` runs the same checks against the Cloudflare version in Cloudflare's local runtime.

## Files

- `server.js` API and sign-in (Hetzner)
- `scripts/import-backup.js` loads a backup into the Hetzner database (used for the move from Cloudflare)
- `worker/index.js`, `wrangler.jsonc` API and sign-in (Cloudflare)
- `public/rules.js` who can see and do what at each stage, shared by browser and server
- `scripts/db.js` database setup; seeds the "Accounts and verification (suggested)" KPI set
- `public/` the app (plain HTML, CSS and JavaScript; no build step)
- `public/calc.js` the scoring, shared by browser and server
  
- `deploy/` systemd service, Nginx config, backup script

Fonts: Host Grotesk (SIL Open Font License, `public/assets/fonts/OFL.txt`). The accent
phrase uses Georgia Italic, the brand guide's fallback, because ATSR's Warbler files are on a testing licence.
