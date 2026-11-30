const https = require('node:https');

function numberConnections(server) {
    const ids = new WeakMap();
    let count = 0;
    server.on(server instanceof https.Server ? 'secureConnection' : 'connection', (socket) => ids.set(socket, ++count));
    return (socket) => ids.get(socket);
}

module.exports = { numberConnections };
