# DinoWorld — Evrima RCON setup

This connector is deliberately **read-only**. It requests `serverdetails`, `getplayerdata`, and `playerlist`, and keeps a single TCP connection open.

## Important security warning

The Isle: Evrima RCON is a custom binary protocol over TCP, not Source RCON. It is **not encrypted**; the RCON password and commands travel as plain TCP data. Game Host Bros also recommends keeping one connection open rather than reconnecting on every command.

For the safest arrangement, run the DinoWorld backend on a host reachable through a private VPN/tunnel and configure `EVRIMA_RCON_HOST=127.0.0.1` plus the forwarded local port. If you do not have a private route or a host-side RCON source-IP restriction, leave the connector disabled. Do not simply expose the RCON port to the public internet.

## Environment variables

Add to `.env` (never to `public/index.html`):

```env
EVRIMA_RCON_HOST=127.0.0.1
EVRIMA_RCON_PORT=27395
EVRIMA_RCON_PASSWORD=YOUR_RCON_PASSWORD
EVRIMA_RCON_ALLOW_INSECURE_REMOTE=0
```

- `EVRIMA_RCON_HOST`: RCON host or local tunnel endpoint.
- `EVRIMA_RCON_PORT`: RCON TCP port shown by your game host panel. Confirm it in Bropanel; do not assume the game port is the RCON port.
- `EVRIMA_RCON_PASSWORD`: RCON password from Bropanel. Never paste it into chat or a frontend file.
- `EVRIMA_RCON_ALLOW_INSECURE_REMOTE`: keep `0`. Set `1` only if you have deliberately restricted RCON access to a trusted source IP or protected the route in another way and accept that the protocol itself remains plaintext.

After changing `.env`, stop and restart DinoWorld. The authenticated dashboard then requests `GET /api/server/live`. The response contains only the signed-in account's own dinosaur record. Admins can request the complete list via `GET /api/admin/server/live`.

## What the UI displays

- Server name, map, online count, maximum player count
- Current dinosaur, Growth percent, health, hunger, thirst and Prime Elder flag for the signed-in user's linked SteamID64

If the SteamID64 returned by Steam does not match the PlayerID reported by the server, the portal will show no active dinosaur rather than guessing.

## Limitations

This integration does not send game-changing commands. The currently verified RCON read endpoints do not include a verified command for applying Prime status or changing the Growth of one specific player. Prime purchases therefore remain admin-reviewed until an approved game-side integration is available.
