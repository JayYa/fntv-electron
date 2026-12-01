const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { useFakeElectron } = require('./fakeElectron.cjs');
const { startMainWindow } = require('./fakeMainWindow.cjs');
const { fakeIpcMain } = require('./fakeIpc.cjs');
const { startFakeNas, trustNasCertificates } = require('./fakeNas.cjs');

const ok = (data) => ({ code: 0, msg: '', data });
const rejected = (msg) => ({ code: 1, msg });
const LOGIN_PATH = /\/v\/api\/v1\/login$/;

async function setup(t, {
    loginResponses = [],
    userInfo = ok({ username: 'alice' }),
    untrustedCertificate = false,
    cookiesFail = false,
    trustCertificate = false,
    rememberCertificate = false,
    accessCodeStatus = null,
    encryptionAvailable = true,
    clearStorageHangs = false,
} = {}) {
    const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fntv-current-login-'));
    const paths = { home: testRoot, temp: testRoot, userData: path.join(testRoot, '.fntv') };
    const ipc = fakeIpcMain();
    const cookies = [];
    const dialogs = [];
    const gatewayRequests = [];
    const clearedStorages = [];
    let mainWindow = null;

    class FakeBrowserWindow extends EventEmitter {
        static getFocusedWindow() { return null; }

        constructor() {
            super();
            mainWindow = this;
            this.loaded = { urls: [], files: [] };
            this.webContents = new EventEmitter();
        }

        loadURL(url) { this.loaded.urls.push(url); return Promise.resolve(); }

        loadFile(file) { this.loaded.files.push(file); return Promise.resolve(); }
    }

    const display = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
    const electronMock = {
        app: {
            isPackaged: false,
            getAppPath() { return testRoot; },
            getPath(name) { return paths[name]; },
            commandLine: { getSwitchValue() { return ''; } },
            setPath(name, value) { paths[name] = value; },
        },
        BrowserWindow: FakeBrowserWindow,
        screen: { getAllDisplays: () => [display], getPrimaryDisplay: () => display },
        powerMonitor: new EventEmitter(),
        ipcMain: ipc.ipcMain,
        dialog: {
            async showMessageBox(...args) {
                dialogs.push(args.at(-1).title);
                return { response: trustCertificate ? 0 : 1, checkboxChecked: rememberCertificate };
            },
        },
        net: {
            request({ url, method }) {
                if (method === 'HEAD') {
                    const probe = new EventEmitter();
                    probe.abort = () => {};
                    probe.end = () => setImmediate(() => probe.emit('response', new EventEmitter()));
                    return probe;
                }
                if (accessCodeStatus === null) throw new Error('no access code, the gateway is not asked');
                gatewayRequests.push(url);
                const request = new EventEmitter();
                request.setHeader = () => {};
                request.abort = () => {};
                request.end = () => setImmediate(() => {
                    const response = new EventEmitter();
                    response.statusCode = accessCodeStatus;
                    request.emit('response', response);
                    response.emit('end');
                });
                return request;
            },
        },
        session: {
            fromPartition() {
                return {
                    setCertificateVerifyProc() {},
                    clearStorageData({ storages }) {
                        if (clearStorageHangs) return new Promise(() => {});
                        clearedStorages.push(...storages);
                        return Promise.resolve();
                    },
                    cookies: {
                        get: async ({ url }) => (url && accessCodeStatus === 200 ? [{ name: 'gateway', value: 'granted' }] : []),
                        async remove(url, name) {
                            const index = cookies.findIndex((cookie) => cookie.url === url && cookie.name === name);
                            if (index >= 0) cookies.splice(index, 1);
                        },
                        async set(cookie) {
                            if (cookiesFail) throw new Error('cookie store unavailable');
                            cookies.push(cookie);
                        },
                    },
                };
            },
        },
        safeStorage: {
            async isAsyncEncryptionAvailable() { return encryptionAvailable; },
            getSelectedStorageBackend() { return 'gnome_libsecret'; },
            async encryptStringAsync(value) { return Buffer.from(value, 'utf8'); },
            async decryptStringAsync(value) { return { result: value.toString('utf8'), shouldReEncrypt: false }; },
        },
    };

    useFakeElectron(t, electronMock);

    t.after(() => {
        fs.rmSync(testRoot, { recursive: true, force: true });
    });

    const reply = (request) => {
        if (request.method === 'POST' && LOGIN_PATH.test(request.path)) return loginResponses.shift();
        return userInfo;
    };
    const nas = await startFakeNas(t, reply);
    const movedNas = await startFakeNas(t, reply);
    const nasRequests = () => [...nas.requests, ...movedNas.requests];

    fs.mkdirSync(paths.userData, { recursive: true });
    if (!untrustedCertificate) trustNasCertificates(paths.userData, [nas, movedNas]);
    startMainWindow();
    const config = require('../../dest/modules/fn_config/loginStore.js');
    ipc.register(require('../../dest/main/ipc/login.js').loginHandlers);

    const passwordLogin = { domain: nas.host, username: 'alice', password: 'secret', useHttps: true };

    return {
        nas: nas.origin,
        movedNas: movedNas.origin,
        passwordLogin,
        loginResponses,
        config,
        cookies,
        dialogs,
        loginRequests: () => nasRequests().filter((request) => LOGIN_PATH.test(request.path)).map(({ url }) => url),
        userInfoRequests: () => nasRequests().filter((request) => request.path.endsWith('/v/api/v1/user/info')),
        rejectedHandshakes: nas.rejectedHandshakes,
        gatewayRequests,
        clearedStorages,
        configFile: () => path.join(paths.userData, 'config.json'),
        mainWindow: () => mainWindow,
        currentLogin: () => require('../../dest/main/common/currentLogin.js'),
        accessGrant: () => require('../../dest/modules/fn_api/accessGrant.js'),
        certTrust: () => require('../../dest/modules/cert_trust/index.js'),
        certTrustAfterRestart() {
            const index = require.resolve('../../dest/modules/cert_trust/index.js');
            delete require.cache[index];
            return require(index);
        },
        login(loginData = passwordLogin) {
            return ipc.invoke('login', loginData);
        },
    };
}

async function assertNothingSaved(world) {
    assert.equal((await world.config.readCurrentLogin())?.token, undefined);
    assert.deepEqual(await world.config.listHistory(), []);
}

const isLoginPage = (file) => path.relative(path.resolve(__dirname, '..', '..'), file) === path.join('resource', 'login', 'index.html');

const FN_ID_HISTORY = { domain: 'alice-fnid', account: 'alice', password: 'secret', accessCode: 'code', useHttps: true };

function fakeStartupWindow() {
    const loaded = { urls: [], files: [] };
    return { loaded, loadURL(url) { loaded.urls.push(url); }, loadFile(file) { loaded.files.push(file); } };
}

async function seedCurrentLogin(world) {
    await world.config.saveCurrentLogin({ account: 'alice', domain: world.nas, token: 'saved-token', accessCode: '', useHttps: true });
}

module.exports = {
    FN_ID_HISTORY,
    ok,
    rejected,
    setup,
    assertNothingSaved,
    isLoginPage,
    fakeStartupWindow,
    seedCurrentLogin,
};
