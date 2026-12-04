# DinoWorld authentication setup

## A. Configure Discord login

1. Open <https://discord.com/developers/applications> and create an application named `DinoWorld Portal` (or your chosen name).
2. Open **OAuth2** in the left menu.
3. Under **Redirects**, add the exact callback URL:
   - Local test: `http://localhost:3000/auth/discord/callback`
   - Production: `https://YOUR-DOMAIN/auth/discord/callback`
4. Save the settings.
5. Copy **Client ID** and **Client Secret** into the backend `.env` file:

   ```dotenv
   DISCORD_CLIENT_ID=your_client_id
   DISCORD_CLIENT_SECRET=your_client_secret
   DISCORD_REDIRECT_URI=http://localhost:3000/auth/discord/callback
   ```

6. The app asks for only `identify`. It does not need a Discord bot token or guild permissions for the login itself.
7. Keep the Client Secret private. Do not paste it into the website HTML, browser console, GitHub, or this chat.

The backend uses Authorization Code + PKCE S256, validates `state`, and checks Discord's `iss` value before exchanging the authorization code.

## B. Configure Steam login

No Steam API key or Steamworks app setup is needed for the browser-based Steam OpenID sign-in included here. Steam OpenID verifies the SteamID64 and can then associate it with the DinoWorld account. It does not provide a Steam display name through this flow alone.

Production Steam sign-in requires the portal to have a stable public HTTPS domain so the OpenID `return_to` URL can be verified.

## C. Configure the DinoWorld admin

1. Sign in to Discord with the account that should administer the portal.
2. Enable Developer Mode in Discord (User Settings → Advanced → Developer Mode).
3. Copy your own user ID from your profile context menu.
4. Put it in `.env`:

   ```dotenv
   ADMIN_DISCORD_IDS=YOUR_NUMERIC_DISCORD_USER_ID
   ```

Multiple IDs can be separated by commas. Only list accounts you control and trust.

## D. Configure the application environment

Copy `.env.example` to `.env`, generate a session secret, and set:

```dotenv
BASE_URL=http://localhost:3000
PORT=3000
NODE_ENV=development
SESSION_SECRET=REPLACE_WITH_RANDOM_SECRET_32_CHARS_OR_LONGER
DISCORD_CLIENT_ID=
DISCORD_CLIENT_SECRET=
DISCORD_REDIRECT_URI=http://localhost:3000/auth/discord/callback
ADMIN_DISCORD_IDS=
TRUST_PROXY=0
```

Generate the secret with:

```bash
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

Install and start:

```bash
npm install
npm start
```

## E. Verify the setup

- `GET /health` should return `ok: true`.
- `GET /api/me` should return `authenticated: false` before login.
- Test Discord sign-in.
- Test Steam sign-in in a separate private/incognito window.
- After signing in with one provider, connect the other provider from the Profile → Account Connections section.
- Confirm both identities show as connected after a successful link.

## Security checklist

- [ ] Use HTTPS before inviting real players.
- [ ] Store `.env` only on the backend host; do not upload it into `public/`.
- [ ] Set a strong unique `SESSION_SECRET`.
- [ ] Set `NODE_ENV=production` in production.
- [ ] Set `TRUST_PROXY=1` only behind a trusted HTTPS reverse proxy.
- [ ] Restrict `ADMIN_DISCORD_IDS` to your own trusted Discord accounts.
- [ ] Keep the SQLite `data/` directory persistent and private.
- [ ] Back up `data/dinoworld.sqlite`.
- [ ] Do not treat demo Coins, Prime requests, or the Admin Console as production functionality yet; the server-side wallet and admin APIs are a separate next phase.
