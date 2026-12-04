# DinoWorld — Publish online with Render

This deployment keeps the Node.js backend and SQLite database together. It is separate from the Game Host Bros game server and from the ECSTASY-managed website.

## Before publishing

- Use the files inside this `dinoworld_portal` folder as the **root** of a private GitHub repository.
- Do **not** upload your local `.env`, `data/` folder, API passwords or OAuth secrets. `.gitignore` excludes `.env` and `data/`.
- The deployment uses the Dockerfile and Render Blueprint in `render.yaml`.
- Render needs a paid web-service instance to attach a persistent disk. The current smallest paid web plan is listed as $7/month (0.5 CPU / 512 MB), and SSD storage is listed separately at $0.25/GB/month. Check the current checkout totals before confirming.

## 1. Create a private GitHub repository

1. Sign in at https://github.com/.
2. Create a new repository, for example `titan-coast-dinoworld`.
3. Set visibility to **Private**.
4. Do not initialize it with another README, license or `.gitignore`.
5. Upload the **contents** of this folder to the repository root (not an extra enclosing `dinoworld_portal` folder). Include `Dockerfile`, `render.yaml`, `package.json`, `server.js`, `lib/`, `public/` and the documentation. Do not upload `.env` or `data/`.

## 2. Create the Render service from the Blueprint

1. Sign in at https://dashboard.render.com/.
2. Choose **New → Blueprint**.
3. Connect GitHub and select the private `titan-coast-dinoworld` repository.
4. Render reads `render.yaml`. It creates a Docker web service, a 1 GB persistent disk at `/app/data`, and a `/health` health check.
5. During the initial Blueprint setup, provide the prompted values:
   - `DISCORD_CLIENT_ID`: the Client ID from **your own Discord OAuth application used by the local DinoWorld login**. Do not use ECSTASY's Discord application ID unless that is actually the app you own and configured.
   - `DISCORD_CLIENT_SECRET`: the matching secret from that same Discord application. Keep it private.
   - `ADMIN_DISCORD_IDS`: your numeric Discord **user ID**, not the application Client ID.
6. Review the plan and disk charges, then apply the Blueprint.

The Blueprint generates `SESSION_SECRET` and sets `BASE_URL` from Render's assigned HTTPS URL. The app defaults `DISCORD_REDIRECT_URI` to `${BASE_URL}/auth/discord/callback`.

## 3. Add the production Discord callback URL

After Render creates the service, copy its HTTPS URL, such as `https://titan-coast-dinoworld.onrender.com`. In your own Discord Developer Portal application, open **OAuth2 → Redirects** and add exactly:

`https://YOUR-RENDER-HOSTNAME.onrender.com/auth/discord/callback`

Keep the existing localhost callback if you still want local development. Save the OAuth settings. Steam OpenID uses the configured `BASE_URL` automatically and does not need a separate Steam developer callback registration.

## 4. Verify the deployment

- Open `https://YOUR-RENDER-HOSTNAME.onrender.com/health`. It should return JSON with `ok: true`.
- Open the homepage and test Discord and Steam sign-in.
- Check Render → Logs if startup fails. Common causes are incorrect Discord credentials, a wrong callback URL, or missing environment variables.

## 5. Add your own domain later (optional)

Render first provides an `onrender.com` address. Later, in the service's **Settings → Custom Domains**, add a domain you own and configure the DNS records Render displays. Render automatically provisions TLS for verified custom domains. Then update `BASE_URL` and the Discord OAuth redirect to the new domain. The ECSTASY subdomain `dinoworld.ecstasyevrima.com` is managed by ECSTASY and does not automatically point to this separate application; use it only if ECSTASY explicitly lets you configure it as an external custom domain.

## 6. Important limitations of this first online release

- The Render app is the public website/backend. It is **not** installed inside the Game Host Bros game-server folder.
- The SQLite database and login sessions are stored on the persistent disk at `/app/data`. Render's normal filesystem is otherwise ephemeral.
- The website can be online before RCON is connected. Keep the RCON variables empty for the first deployment. Evrima RCON is unencrypted; do not expose its port publicly or set `EVRIMA_RCON_ALLOW_INSECURE_REMOTE=1` without a trusted private network/source-IP restriction.
- The bundled RCON connector is read-only. The Prime Grow shop records and reserves paid requests, but the actual in-game individual Prime/Growth change is **not automated** in this release. A tested game-side mod/API is still required before enabling automatic delivery.
- Local test accounts and balances are not copied automatically. The live server starts with a new database unless you perform a separate, secure SQLite migration.

## Local development

For local work, continue using `.env` and `start-local-windows.bat`. The local callback is `http://localhost:3000/auth/discord/callback`.
