/* eslint-disable no-console */
const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');
const { v4: uuidv4 } = require('uuid');

const PORT = 8008;
const ROUND_SYMBOL_COUNTS = [5, 6, 8, 9, 10, 12, 14, 17, 18, 20, 24, 26, 28, 30, 32]; // rounds 1..15


// Load a big bank of emojis/symbols. Ensure it's large enough for the biggest round and many players.
const SYMBOLS = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'data', 'words.json'), 'utf8')
);

// Basic sanity
if (!Array.isArray(SYMBOLS) || SYMBOLS.length < 600) {
  console.warn(
    '[WARN] data/words.json should contain a large emoji list (>=600) for comfortable play.'
  );
}

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
const server = http.createServer(app);

// WebSocket server
const wss = new WebSocketServer({ server });

// In-memory game state
const state = {
  round: 1,
  targetCard: [],
  players: new Map(), // clientId -> { id, name, score, card, ws, lastSeen, connected }
  startedAt: Date.now(),
  events: [], // {ts, msg}
  gameOver: false,
  nextResetTimer: null
};

function logEvent(msg) {
  const e = { ts: Date.now(), msg };
  state.events.push(e);
  // Keep last 100 events
  if (state.events.length > 100) state.events.shift();
  broadcast({ type: 'event_log', events: [e] });
}

function sampleUnique(arr, k, exclude = new Set()) {
  // picks k unique items from arr not in exclude
  const choices = [];
  const used = new Set(exclude);
  let tries = 0;
  while (choices.length < k) {
    if (tries > k * 1000) throw new Error('Sampling overflow');
    const x = arr[Math.floor(Math.random() * arr.length)];
    if (!used.has(x)) {
      used.add(x);
      choices.push(x);
    }
    tries++;
  }
  return choices;
}

function generateTargetCard(symbolCount) {
  return sampleUnique(SYMBOLS, symbolCount);
}

function generatePlayerCard(targetCard, symbolCount) {
  // Ensure exactly one overlap with target, rest unique not in target
  const shared = targetCard[Math.floor(Math.random() * targetCard.length)];
  const exclude = new Set(targetCard); // keep other symbols different
  const needed = symbolCount - 1;
  const uniques = sampleUnique(SYMBOLS, needed, exclude);
  const card = [...uniques, shared];
  // shuffle
  for (let i = card.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [card[i], card[j]] = [card[j], card[i]];
  }
  return card;
}

function currentSymbolCount() {
  return ROUND_SYMBOL_COUNTS[state.round - 1];
}

function createOrRefreshPlayerCard(p) {
  p.card = generatePlayerCard(state.targetCard, currentSymbolCount());
}

function startRound(roundNum) {
  state.round = roundNum;
  state.gameOver = false;
  if (state.nextResetTimer) {
    clearTimeout(state.nextResetTimer);
    state.nextResetTimer = null;
  }
  state.targetCard = generateTargetCard(currentSymbolCount());
  for (const p of state.players.values()) {
    createOrRefreshPlayerCard(p);
  }
  logEvent(`Round ${state.round} started.`);
  broadcastState();
}

function nextRoundOrEnd(winner) {
  if (state.round >= 15) {
    // End game
    state.gameOver = true;
    const leaderboard = getLeaderboard();
    let winnerName = winner?.name || 'Unknown';
    logEvent(`Game over! Winner: ${winnerName}`);
    broadcast({
      type: 'game_over',
      winner: winnerName,
      leaderboard
    });
    // restart after 15 seconds
    state.nextResetTimer = setTimeout(resetGame, 15000);
  } else {
    startRound(state.round + 1);
  }
}

function resetGame() {
  for (const p of state.players.values()) {
    p.score = 0;
  }
  state.events = [];
  startRound(1);
}

function getPublicPlayer(p) {
  return {
    id: p.id,
    name: p.name,
    score: p.score
  };
}

function getLeaderboard() {
  const arr = Array.from(state.players.values())
    .filter(p => p.connected)
    .sort((a, b) => b.score - a.score)
    .slice(0, 10)
    .map(getPublicPlayer);
  return arr;
}

function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const p of state.players.values()) {
    if (p.ws && p.connected && p.ws.readyState === 1) {
      try {
        p.ws.send(data);
      } catch {}
    }
  }
}

function broadcastState(toWs = null) {
  const payload = {
    type: 'state_sync',
    round: state.round,
    targetCard: state.targetCard,
    symbolCount: currentSymbolCount(),
    players: Array.from(state.players.values()).map(getPublicPlayer),
    leaderboard: getLeaderboard(),
    events: state.events,
    gameOver: state.gameOver
  };
  if (toWs) {
    try {
      toWs.send(JSON.stringify(payload));
    } catch {}
  } else {
    broadcast(payload);
  }
}

function attach(ws, clientId, claimedName) {
  let p = state.players.get(clientId);
  if (!p) {
    p = {
      id: clientId,
      name: sanitizeName(claimedName),
      score: 0,
      card: [],
      ws,
      lastSeen: Date.now(),
      connected: true
    };
    state.players.set(clientId, p);
    createOrRefreshPlayerCard(p);
    logEvent(`Player joined: ${p.name}`);
  } else {
    p.ws = ws;
    p.connected = true;
    p.lastSeen = Date.now();
    if (claimedName) p.name = sanitizeName(claimedName);
    // refresh card if symbol count changed or no card
    if (!p.card || p.card.length !== currentSymbolCount()) {
      createOrRefreshPlayerCard(p);
    }
  }
  broadcast({
    type: 'leaderboard',
    leaderboard: getLeaderboard()
  });
  broadcastState(ws);
}

function sanitizeName(n) {
  if (!n) return 'Anon';
  const s = String(n).slice(0, 16).trim();
  return s.length ? s : 'Anon';
}

// Periodic cleanup: mark disconnected clients and remove stale
setInterval(() => {
  const now = Date.now();
  for (const p of state.players.values()) {
    const idle = now - p.lastSeen;
    const dead = !p.connected && idle > 60000; // 60s after disconnect
    if (dead) {
      state.players.delete(p.id);
      logEvent(`Player removed: ${p.name}`);
    }
  }
  broadcast({ type: 'leaderboard', leaderboard: getLeaderboard() });
}, 5000);

// Heartbeat pings
setInterval(() => {
  for (const p of state.players.values()) {
    if (p.ws && p.ws.readyState === 1) {
      try {
        p.ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
      } catch {}
    }
  }
}, 4000);

// Handle WebSocket connections
wss.on('connection', (ws) => {
  let boundId = null;

  ws.on('message', (raw) => {
    let msg = null;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.type === 'hello') {
      const clientId = msg.clientId || uuidv4();
      boundId = clientId;
      attach(ws, clientId, msg.name);
      ws.send(JSON.stringify({ type: 'hello_ack', clientId }));
      return;
    }

    if (!boundId) return;

    const p = state.players.get(boundId);
    if (!p) return;

    p.lastSeen = Date.now();

    switch (msg.type) {
      case 'set_name': {
        const old = p.name;
        p.name = sanitizeName(msg.name);
        if (old !== p.name) {
          logEvent(`Player renamed: ${old} → ${p.name}`);
          broadcast({ type: 'leaderboard', leaderboard: getLeaderboard() });
        }
        break;
      }
      case 'request_state': {
        // client reconciling after refresh
        // ensure card matches current round symbol count
        if (!p.card || p.card.length !== currentSymbolCount()) {
          createOrRefreshPlayerCard(p);
        }
        broadcastState(ws);
        break;
      }
      case 'get_my_card': {
        ws.send(JSON.stringify({ type: 'your_card', card: p.card }));
        break;
      }
      case 'select_symbol': {
        if (state.gameOver) break;
        const sym = msg.symbol;
        const isOnTarget = state.targetCard.includes(sym);
        const isOnPlayer = p.card.includes(sym);
        if (isOnTarget && isOnPlayer) {
          p.score += 1;
          logEvent(`Round ${state.round} winner: ${p.name}`);
          broadcast({ type: 'round_win', winner: p.name, round: state.round });
          nextRoundOrEnd(p);
        } else {
          // benign feedback
          ws.send(JSON.stringify({ type: 'invalid_pick' }));
        }
        broadcast({ type: 'leaderboard', leaderboard: getLeaderboard() });
        break;
      }
      case 'pong': {
        // client answered
        break;
      }
      default:
        break;
    }
  });

  ws.on('close', () => {
    if (!boundId) return;
    const p = state.players.get(boundId);
    if (p) {
      p.connected = false;
      p.ws = null;
      p.lastSeen = Date.now();
      logEvent(`Player disconnected: ${p.name}`);
      broadcast({ type: 'leaderboard', leaderboard: getLeaderboard() });
    }
  });
});

// Start initial round
startRound(1);

server.listen(PORT, () => {
  console.log(`SpotIt server running http://0.0.0.0:${PORT}`);
});
