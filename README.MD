# SpotIt — Multiplayer Dobble-like Web Game

Fast, lightweight Node + Express + WebSocket app. Unlimited players, mobile-first, persistent usernames and state continuity, auto-trim of stale players, event feed, leaderboard, and 15-second auto-restart after round 10.

## Features
- **Port 8008** by default.
- **Rounds:** 15 rounds with symbol counts per card: 5, 6, 8, 9, 10, 12, 14, 17, 18, 20, 24, 26, 28, 30, 32.
- **Dobble math:** Each count equals _n+1_ for prime-power _n_ (so unique single matches are consistent).
- **Persistence:** LocalStorage keeps client ID and username; server persists scores and round state. If the page refreshes mid-game, the server resyncs current state and refreshes the player’s card if the round advanced.
- **Disconnect handling:** If disconnected for **>10 seconds**, the page auto-reloads.
- **Leaderboard & Events:** Top 10, auto-removes stale/disconnected players; live event log for joins/leaves/wins/rounds.

## Install
```bash
npm install
npm start
# http://localhost:8008
