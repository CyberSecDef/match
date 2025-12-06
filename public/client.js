(() => {
    const WS_PROTOCOL = location.protocol === 'https:' ? 'wss' : 'ws';
    const WS_URL = `${WS_PROTOCOL}://${location.host}`; // same host:8008
    const els = {
        round: document.getElementById('statusRound'),
        conn: document.getElementById('statusConn'),
        score: document.getElementById('scoreBadge'),
        nameInput: document.getElementById('nameInput'),
        saveNameBtn: document.getElementById('saveNameBtn'),
        target: document.getElementById('targetCard'),
        yours: document.getElementById('yourCard'),
        lbList: document.getElementById('lbList'),
        logList: document.getElementById('logList'),
        modal: document.getElementById('winnerModal'),
        modalTitle: document.getElementById('winnerTitle'),
        modalDetails: document.getElementById('winnerDetails'),
        modalClose: document.getElementById('closeModal')
    };

    const store = {
        get id() { return localStorage.getItem('clientId'); },
        set id(v) { localStorage.setItem('clientId', v); },
        get name() { return localStorage.getItem('playerName') || ''; },
        set name(v) { localStorage.setItem('playerName', v || ''); },
        setLastWsClose(ts) { localStorage.setItem('lastWsClose', String(ts)); },
        getLastWsClose() { return Number(localStorage.getItem('lastWsClose') || '0'); }
    };

    let ws = null;
    let myScore = 0;
    let yourCard = [];
    let targetCard = [];
    let currentRound = 1;
    let disconnectTimer = null;

    function connect() {
        ws = new WebSocket(WS_URL);
        setStatusConn('warn', 'Connecting…');

        ws.addEventListener('open', () => {
            setStatusConn('ok', 'Connected');
            const hello = {
                type: 'hello',
                clientId: store.id || null,
                name: store.name || null
            };
            ws.send(JSON.stringify(hello));
            // ask for state
            ws.send(JSON.stringify({ type: 'request_state' }));
        });

        ws.addEventListener('message', (ev) => {
            let msg = null;
            try { msg = JSON.parse(ev.data); } catch { return; }

            switch (msg.type) {
                case 'hello_ack':
                    if (!store.id) store.id = msg.clientId;
                    break;
                case 'state_sync':
                    currentRound = msg.round;
                    targetCard = msg.targetCard || [];
                    renderRound(msg.round);
                    renderTarget(targetCard);
                    // request my card
                    ws.send(JSON.stringify({ type: 'get_my_card' }));
                    renderLeaderboard(msg.leaderboard || []);
                    if (Array.isArray(msg.events)) {
                        // wipe and refill
                        els.logList.innerHTML = '';
                        msg.events.forEach(addEventLine);
                    }
                    if (msg.gameOver) setStatusConn('ok', 'Connected (finished)');
                    break;
                case 'your_card':
                    yourCard = msg.card || [];
                    renderYourCard(yourCard);
                    break;
                case 'leaderboard':
                    renderLeaderboard(msg.leaderboard || []);
                    break;
                case 'event_log':
                    (msg.events || []).forEach(addEventLine);
                    break;
                case 'round_win':
                    // someone else might have won; we just note
                    break;
                case 'game_over':
                    openWinner(msg.winner, msg.leaderboard || []);
                    break;
                case 'ping':
                    // respond
                    safeSend({ type: 'pong', ts: Date.now() });
                    break;
                case 'invalid_pick':
                    // gentle nudge; no UI spam needed
                    break;
            }
        });

        ws.addEventListener('close', () => {
            store.setLastWsClose(Date.now());
            setStatusConn('bad', 'Disconnected');
            // If disconnected > 10s, auto-reload
            clearTimeout(disconnectTimer);
            disconnectTimer = setTimeout(() => {
                const last = store.getLastWsClose();
                if (Date.now() - last > 10000) {
                    location.reload();
                } else {
                    // try reconnecting
                    connect();
                }
            }, 3000);
        });

        ws.addEventListener('error', () => {
            // let the close handler decide
        });
    }

    function safeSend(obj) {
        try {
            if (ws && ws.readyState === 1) {
                ws.send(JSON.stringify(obj));
            }
        } catch { }
    }

    function setStatusConn(className, text) {
        els.conn.classList.remove('ok', 'warn', 'bad');
        els.conn.classList.add(className);
        els.conn.textContent = text;
    }

    function renderRound(r) {
        currentRound = r;
        els.round.textContent = `Round ${r}/15`;
    }

    function renderTarget(arr) {
        els.target.innerHTML = '';
        arr.forEach(sym => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'sym readonly'; // visually same, no action
            btn.textContent = sym;
            // No click handler needed; leaving it inert keeps full opacity
            els.target.appendChild(btn);
        });
    }


    function renderYourCard(arr) {
        els.yours.innerHTML = '';
        arr.forEach(sym => {
            const btn = document.createElement('button');
            btn.className = 'sym';
            btn.textContent = sym;
            btn.addEventListener('click', () => {
                // submit selection
                safeSend({ type: 'select_symbol', symbol: sym });
            });
            els.yours.appendChild(btn);
        });
    }

    function renderLeaderboard(lb) {
        els.lbList.innerHTML = '';
        lb.forEach((p, idx) => {
            const li = document.createElement('li');
            const me = (p.id === store.id);
            if (me) myScore = p.score || 0;
            li.innerHTML = `<strong>${idx + 1}.</strong> ${escapeHtml(p.name)} <span class="score">${p.score || 0}</span>${me ? ' ⭐' : ''}`;
            els.lbList.appendChild(li);
        });
        els.score.textContent = `Score: ${myScore || 0}`;
    }

    function addEventLine(e) {
        const d = new Date(e.ts);
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        const ss = String(d.getSeconds()).padStart(2, '0');
        const div = document.createElement('div');
        div.className = 'line';
        div.innerHTML = `<span class="ts">${hh}:${mm}:${ss}</span>${escapeHtml(e.msg)}`;
        els.logList.appendChild(div);
        els.logList.scrollTop = els.logList.scrollHeight;
    }

    function openWinner(name, leaderboard) {
        els.modalTitle.textContent = 'Game Over';
        const top = (leaderboard[0] && leaderboard[0].name) ? leaderboard[0].name : name || 'Player';
        const lines = ['Winner: ' + escapeHtml(top), '', 'Top players:'];
        leaderboard.forEach((p, i) => lines.push(`${i + 1}. ${p.name} — ${p.score}`));
        els.modalDetails.textContent = lines.join('\n');
        els.modal.classList.remove('hidden');
    }

    els.modalClose.addEventListener('click', () => {
        els.modal.classList.add('hidden');
    });

    // Name persistence
    els.nameInput.value = store.name || '';
    els.saveNameBtn.addEventListener('click', () => {
        const val = (els.nameInput.value || '').slice(0, 16).trim();
        store.name = val;
        safeSend({ type: 'set_name', name: val });
    });

    function escapeHtml(s) {
        return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    // Connect on load
    connect();
})();
