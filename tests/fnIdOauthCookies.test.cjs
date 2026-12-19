const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setupLogin, sysConfig } = require('./helpers/fnIdLogin.cjs');

const loginCookie = () => ({ type: 'XHR', url: '/sac/rpcproxy/v1/new-user-guide/status', cookie: 'fnos-token=abc; other=x=y' });

async function reachOauth(login, nas) {
    const oauthWindow = await login.start();
    login.navigate('will-navigate', `${nas}/v`);
    await login.finishLoad(`${nas}/v`);
    await login.bridge(loginCookie());
    await login.bridge(sysConfig(nas));
    return oauthWindow;
}

for (const { scheme, host, domain } of [
    { scheme: 'https', host: '::1', domain: '[::1]' },
    { scheme: 'http', host: '127.0.0.1', domain: '127.0.0.1' },
    { scheme: 'https', host: 'localhost', domain: 'localhost' },
]) {
    test(`forwards the login cookies to the OAuth address of a ${scheme} NAS at ${host} with the cookie domain ${domain}`, async (t) => {
        const login = await setupLogin(t, { scheme, host });
        const { nas } = login;
        const oauthWindow = await reachOauth(login, nas);

        const forwarded = login.cookieSets.filter((cookie) => cookie.name !== 'mode');
        assert.deepEqual(forwarded.map(({ name, value, domain: d, url }) => ({ name, value, d, url })), [
            { name: 'fnos-token', value: 'abc', d: domain, url: nas },
            { name: 'other', value: 'x=y', d: domain, url: nas },
        ]);
        assert.ok(login.cookieSets.some((cookie) => cookie.name === 'mode' && cookie.value === 'relay' && cookie.url === nas));
        assert.equal(oauthWindow.loaded.at(-1), `${nas}/signin?client_id=app1&redirect_uri=${encodeURIComponent(`${nas}/v/oauth/result`)}`);
    });
}

test('a cookie the session refuses is logged as a warning without its value and the login still moves to the OAuth page', async (t) => {
    const login = await setupLogin(t);
    const warnings = [];
    t.mock.method(require('../dest/modules/logger/index.js'), 'warn', (...args) => warnings.push(args.map(String).join(' ')));
    const oauthWindow = await login.start();
    login.refuseCookies();
    await reachOauth(login, login.nas);

    assert.ok(oauthWindow.loaded.at(-1)?.startsWith(`${login.nas}/signin?client_id=app1&`), oauthWindow.loaded.at(-1));
    const cookieWarnings = warnings.filter((line) => line.includes('Cookie'));
    assert.equal(cookieWarnings.length, 3);
    assert.ok(cookieWarnings.every((line) => !line.includes('abc')));
});

test('the OAuth configuration the client requests itself forwards the cookies and moves to the same OAuth page', async (t) => {
    const sysConfigOauth = { app_id: 'app1' };
    const login = await setupLogin(t, { host: '::1', sysConfigOauth });
    const { nas } = login;
    sysConfigOauth.url = nas;
    const oauthWindow = await login.start();
    login.navigate('will-navigate', `${nas}/v`);
    await login.finishLoad(`${nas}/v`);

    await Promise.all([
        once(oauthWindow, 'loadURL', { signal: AbortSignal.timeout(5000) }),
        login.bridge(loginCookie()),
    ]);

    assert.ok(login.nasRequests().some((request) => request.url.includes('/v/api/v1/sys/config')));
    assert.ok(login.cookieSets.some((cookie) => cookie.name === 'fnos-token' && cookie.domain === '[::1]'));
    assert.equal(oauthWindow.loaded.at(-1), `${nas}/signin?client_id=app1&redirect_uri=${encodeURIComponent(`${nas}/v/oauth/result`)}`);
});
