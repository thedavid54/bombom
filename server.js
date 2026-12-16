// npm install ws
const WebSocket = require('ws');
const wss = new WebSocket.Server({ port: 3000 });
const rooms = new Map();

wss.on('connection', (ws) => {
    let currentRoom = null;

    ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());

        if (msg.type === 'join') {
            currentRoom = msg.room;
            if (!rooms.has(currentRoom)) rooms.set(currentRoom, []);
            const clients = rooms.get(currentRoom);

            if (clients.length >= 2) {
                ws.send(JSON.stringify({ type: 'error', message: 'Oda dolu' }));
                return;
            }

            clients.push(ws);
            const role = clients.length === 1 ? 'p1' : 'p2';
            ws.send(JSON.stringify({ type: 'role', role }));
        } else if (currentRoom && rooms.has(currentRoom)) {
            rooms.get(currentRoom).forEach((client) => {
                if (client !== ws && client.readyState === WebSocket.OPEN) {
                    client.send(JSON.stringify(msg));
                }
            });
        }
    });

    ws.on('close', () => {
        if (currentRoom && rooms.has(currentRoom)) {
            const filtered = rooms.get(currentRoom).filter((c) => c !== ws);
            if (filtered.length === 0) rooms.delete(currentRoom);
            else rooms.set(currentRoom, filtered);
        }
    });
});