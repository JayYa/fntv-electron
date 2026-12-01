const path = require('node:path');

const CORE_DIR = path.join(__dirname, '..', '..', 'dest', 'modules', 'fn_api', 'core');

async function listen(t, server, host = '127.0.0.1') {
    await new Promise((resolve) => server.listen(0, host, resolve));
    t.after(() => new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
    }));
    return server.address().port;
}

function nasContext(overrides = {}) {
    const logged = [];
    const record = (...args) => logged.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
    return { accessCookie: () => '', skipVerify: () => false, log: { warn: record, error: record }, logged, ...overrides };
}

module.exports = { CORE_DIR, listen, nasContext };
