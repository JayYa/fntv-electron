const test = require('node:test');
const assert = require('node:assert/strict');
const { openWebUiPage } = require('./helpers/webUiPage.cjs');

const GUID = '0123456789abcdef0123456789abcdef';
const ORIGIN = 'https://nas.local';

function recordPopstates(page) {
    const seen = [];
    page.window.addEventListener('popstate', event => {
        seen.push({ path: page.window.location.pathname, state: event.state });
    });
    return seen;
}

function waitForNextTask() {
    return new Promise(resolve => setTimeout(resolve, 10));
}

async function refreshOn(t, url) {
    const page = await openWebUiPage(t, { url, html: '<div id="root"></div>' });
    page.window.history.replaceState({ key: 'abc', usr: null }, '', url);
    const before = {
        href: page.window.location.href,
        length: page.window.history.length,
        state: page.window.history.state,
    };
    const popstates = recordPopstates(page);
    page.push('web-ui-refresh');
    await waitForNextTask();
    return { page, before, popstates };
}

for (const [name, path] of [
    ['season page', `/v/tv/season/${GUID}`],
    ['show page', `/v/tv/${GUID}`],
    ['movie detail', `/v/movie/${GUID}`],
]) {
    test(`refreshing the web UI on a ${name} detours through the home page and comes back`, async t => {
        const { page, before, popstates } = await refreshOn(t, `${ORIGIN}${path}`);

        assert.deepEqual(popstates, [
            { path: '/v', state: before.state },
            { path, state: before.state },
        ]);
        assert.equal(page.window.location.href, before.href);
        assert.equal(page.window.history.length, before.length);
        assert.deepEqual(page.window.history.state, before.state);
    });
}

test('refreshing the web UI on the home page detours through a route the web UI does not have', async t => {
    const { page, before, popstates } = await refreshOn(t, `${ORIGIN}/v`);

    assert.equal(popstates.length, 2);
    assert.notEqual(popstates[0].path, '/v');
    assert.match(popstates[0].path, /^\/v\/./);
    assert.equal(popstates[1].path, '/v');
    assert.equal(page.window.location.href, before.href);
    assert.equal(page.window.history.length, before.length);
});

for (const [name, url] of [
    ['category list page', `${ORIGIN}/v/list/movie`],
    ['favorites page', `${ORIGIN}/v/favorite`],
    ['library page', `${ORIGIN}/v/library/${GUID}`],
    ['search page', `${ORIGIN}/v/search?keyword=abc`],
    ['unknown page', `${ORIGIN}/v/somewhere/new`],
    ['login page', 'file:///C:/app/resource/login/index.html'],
]) {
    test(`refreshing the web UI leaves a ${name} alone`, async t => {
        const { page, before, popstates } = await refreshOn(t, url);

        assert.deepEqual(popstates, []);
        assert.equal(page.window.location.href, before.href);
    });
}

test('a failing refresh is logged as a warning and does not escape', async t => {
    const page = await openWebUiPage(t, { url: `${ORIGIN}/v/movie/${GUID}`, html: '<div id="root"></div>' });
    page.window.history.replaceState = () => { throw new Error('history is gone'); };

    assert.doesNotThrow(() => page.push('web-ui-refresh'));
    await waitForNextTask();

    assert.equal(page.logs('warn').length, 1);
    assert.match(String(page.logs('warn')[0][0]), /刷新网页端/);
});
