# DinoWorld Portal — Titan Coast Prime Grow Shop

An English-language The Isle: Evrima community portal for Titan Coast. This release adds the tiered Prime Grow catalogue requested by the server owner while retaining the existing Discord/Steam sign-in, SQLite Isle Coins wallet, and read-only Evrima RCON connector.

## Prime Grow shop prices

The server validates these prices. The player cannot submit their own price from the browser.

| Tier | Price | Species |
|---|---:|---|
| Small Dinos | 900 IC | Dryosaurus, Hypsilophodon, Gallimimus, Pteranodon, Troodon, Herrerasaurus, Omniraptor, Beipiaosaurus, Oviraptor, Austroraptor |
| Medium Dinos | 2,700 IC | Diabloceratops, Dilophosaurus, Ceratosaurus, Carnotaurus, Baryonyx, Pachycephalosaurus, Tenontosaurus, Kentrosaurus |
| Large Dinos | 5,400 IC | Stegosaurus, Allosaurus, Deinosuchus, Maiasaura |
| Apex Dinos | 9,000 IC | Tyrannosaurus, Triceratops |

Every species offers two target choices: **Prime Grow 75%** and **Prime Grow 100%**. Both choices currently cost the same price for their tier; this follows the prices supplied by the server owner. A separate 100% surcharge can be added later if desired.

## Important delivery status

This version implements a real signed-in purchase-request flow:

- Requires an authenticated DinoWorld account with a linked SteamID64.
- Validates species, tier, target growth (75 or 100), and price on the server.
- Calculates the price on the server; browser-submitted price values are ignored.
- Reserves Isle Coins in a SQLite transaction and writes a ledger entry.
- Saves the Prime Grow request with its species, tier, target growth and status.
- Shows the player's order history.
- Shows the admin queue to allow staff to mark a request delivered after verifying the in-game change, or reject it and refund the reserved coins.

**The actual in-game Prime/Growth change is not automated in this build.** The current documented Evrima RCON command set does not include a verified individual Prime/Growth write operation. Do not mark an order delivered until a compatible game-side mod/API has applied and verified it. The shop UI says this clearly. A future UE4SS/game-side API integration is required for hands-free delivery.

## Requirements

- Node.js 22 or newer.
- Persistent storage for `data/dinoworld.sqlite`.
- Discord OAuth2 application for sign-in.
- Steam OpenID 2.0 sign-in.
- HTTPS for production.
- Optional secure tunnel/VPN for read-only Evrima RCON.

## Run locally

1. Extract the ZIP.
2. Copy `.env.example` to `.env` (or run `start-local-windows.bat`, which does this if `.env` is absent).
3. Generate a session secret:

   ```bash
   node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
   ```

4. Add the generated value to `SESSION_SECRET` in `.env`.
5. Set Discord OAuth values and register the exact redirect URI in Discord Developer Portal, e.g. `http://localhost:3000/auth/discord/callback`.
6. Add your own trusted Discord ID to `ADMIN_DISCORD_IDS` if you need admin access.
7. Run:

   ```bash
   npm install
   npm start
   ```

8. Open `http://localhost:3000` and sign in with Discord or Steam.

## Existing database compatibility

On startup, the backend adds the `tier` and `target_growth` fields to an existing `prime_requests` table if they are missing. Existing accounts, balances, transactions and requests are retained. Back up the `data` folder before upgrading any live installation.

## Secure RCON

Evrima RCON is an unencrypted custom TCP protocol. Use a private VPN/tunnel or host-level source-IP restriction. Do not place an RCON password in HTML, browser JavaScript, or a public repository. The connector remains read-only and currently uses `serverdetails`, `getplayerdata` and `playerlist`.

Example environment values when a secure local tunnel forwards the remote RCON port to localhost:

```env
EVRIMA_RCON_HOST=127.0.0.1
EVRIMA_RCON_PORT=27395
EVRIMA_RCON_PASSWORD=replace-with-your-rcon-password
EVRIMA_RCON_ALLOW_INSECURE_REMOTE=0
```

## Admin queue

Admin status is determined only by `ADMIN_DISCORD_IDS` on the server. In the Staff Console, each pending Prime Grow order can be marked delivered after manual in-game verification or rejected to refund the reserved coins. The UI labels the completion action accordingly.

## Deploying publicly

Deploy the Node.js app separately from the game server on a host that supports a persistent Node.js process and persistent disk. Configure a public HTTPS domain, set `BASE_URL`, `DISCORD_REDIRECT_URI`, `NODE_ENV=production`, `TRUST_PROXY` only behind a trusted reverse proxy, and preserve the `data` directory. Do not upload this web app into the game server's `TheIsle` folder.


## Publish online

See `README-DEPLOY-RENDER.md` for a guided Render deployment. The app supports `DATA_DIR` so its SQLite file can live on a persistent disk. The HTTP server binds to `0.0.0.0` for hosted web services.
