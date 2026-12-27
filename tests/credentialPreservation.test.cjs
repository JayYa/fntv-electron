const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {
    SAVED_CREDENTIALS,
    assertCredentialsRestored,
    seedLoggedInConfig,
    setupConfig,
    logInWithHistory,
    readHistoryWithCredentials,
} = require('./helpers/credentialConfig.cjs');

const SETTERS = {
    appDownloadProxy: (config) => config.set('appDownloadProxy', { enabled: true, proxyUrl: 'https://proxy.example' }),
    mpvPlayback: (config) => config.set('mpvPlayback', false),
    nasLocalProxy: (config) => config.set('nasLocalProxy', true),
    closeBehavior: (config) => config.set('closeBehavior', 'quit'),
    userMpvPath: (config) => config.set('userMpvPath', '/usr/bin/mpv'),
    mpvVolume: (config) => config.setMpvVolume(10),
    trayNotificationShown: (config) => config.markTrayNotificationShown(),
};

test('non-credential setters keep undecryptable ciphertext so it decrypts once the key recovers', async (t) => {
    const { loadStores, undecryptable } = setupConfig(t);
    const config = loadStores();
    await seedLoggedInConfig(config);

    SAVED_CREDENTIALS.forEach((value) => undecryptable.add(value));
    assert.equal((await config.readCurrentLogin()).token, '');
    for (const write of Object.values(SETTERS)) {
        write(config);
    }

    undecryptable.clear();
    await assertCredentialsRestored(config);
});

test('writing another field keeps each undecryptable credential and the readable credentials intact', async (t) => {
    const { loadStores, undecryptable } = setupConfig(t);
    const config = loadStores();
    await seedLoggedInConfig(config);

    for (const [index, failing] of SAVED_CREDENTIALS.entries()) {
        undecryptable.clear();
        undecryptable.add(failing);
        config.setMpvVolume(10 + index);

        undecryptable.clear();
        await assertCredentialsRestored(config);
        assert.equal(config.mpvVolume(), 10 + index);
    }
});

test('adding another history entry keeps the undecryptable entries', async (t) => {
    const { loadStores, undecryptable } = setupConfig(t);
    const config = loadStores();
    await seedLoggedInConfig(config);

    undecryptable.add('saved-password');
    undecryptable.add('saved-history-access-code');
    await logInWithHistory(config, { domain: 'other.example', account: 'other', password: 'other-password' });

    undecryptable.clear();
    assert.deepEqual((await readHistoryWithCredentials(config)).map((item) => item.password), ['other-password', 'saved-password']);
    assert.equal((await readHistoryWithCredentials(config))[1].accessCode, 'saved-history-access-code');
});

test('logging out while the token is undecryptable does not erase its ciphertext', async (t) => {
    const { loadStores, undecryptable } = setupConfig(t);
    const config = loadStores();
    await seedLoggedInConfig(config);

    undecryptable.add('saved-token');
    assert.equal(await config.clearToken(), true);

    undecryptable.clear();
    await assertCredentialsRestored(config);
});

test('logging in again replaces undecryptable credentials with the new values', async (t) => {
    const { loadStores, configPath, undecryptable } = setupConfig(t);
    const config = loadStores();
    await seedLoggedInConfig(config);

    SAVED_CREDENTIALS.forEach((value) => undecryptable.add(value));
    await config.saveNewLogin({
        account: 'user',
        domain: 'https://nas.example',
        token: 'new-token',
        accessCode: 'new-access-code',
        useHttps: true,
    }, {
        domain: 'nas.example',
        account: 'user',
        password: 'new-password',
        accessCode: 'new-history-access-code',
        useHttps: true,
    });

    assert.equal((await config.readCurrentLogin()).token, 'new-token');
    assert.equal((await config.readCurrentLogin()).accessCode, 'new-access-code');
    assert.equal((await readHistoryWithCredentials(config)).length, 1);
    assert.equal((await readHistoryWithCredentials(config))[0].password, 'new-password');
    assert.equal((await readHistoryWithCredentials(config))[0].accessCode, 'new-history-access-code');
    const stored = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.equal(Buffer.from(stored.token.replace('safe-storage:v1:', ''), 'base64').toString(), 'protected:new-token');
});

test('logging in without an access code clears the undecryptable one so startup can restore the session', async (t) => {
    const { loadStores, undecryptable } = setupConfig(t);
    const config = loadStores();
    await seedLoggedInConfig(config);

    undecryptable.add('saved-access-code');
    await config.saveCurrentLogin({
        account: 'user',
        domain: 'https://nas.example',
        token: 'new-token',
        accessCode: '',
        useHttps: true,
    });

    assert.equal((await config.readCurrentLogin()).token, 'new-token');
    assert.equal((await config.readCurrentLogin()).accessCode, '');
});

test('deleting history removes undecryptable entries on request', async (t) => {
    const { loadStores, configPath, undecryptable } = setupConfig(t);
    const config = loadStores();
    await seedLoggedInConfig(config);
    await logInWithHistory(config, { domain: 'other.example', account: 'other', password: 'other-password' });

    undecryptable.add('saved-password');
    assert.equal(await config.removeHistory({ domain: 'nas.example', account: 'user' }), true);
    assert.deepEqual((await readHistoryWithCredentials(config)).map((item) => item.domain), ['other.example']);

    undecryptable.add('other-password');
    await config.clearHistory();
    assert.deepEqual(JSON.parse(fs.readFileSync(configPath, 'utf8')).history, []);
});
