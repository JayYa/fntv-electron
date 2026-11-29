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
    ['other video detail', `/v/other/${GUID}`],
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

test('refreshing the web UI recognizes a detail page behind a hash route the same way play entries do', async t => {
    const url = `${ORIGIN}/#/v/tv/season/${GUID}?tab=episodes`;
    const { page, before, popstates } = await refreshOn(t, url);

    assert.deepEqual(popstates.map(popstate => popstate.path), ['/v', '/']);
    assert.equal(page.window.location.href, before.href);
    assert.equal(page.window.history.length, before.length);
});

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

const SCROLLER_HTML = '<div id="root"><div class="season-scroller"></div></div>';

function scroller(page) {
    return page.document.querySelector('.season-scroller');
}

function remountScrollerAfterEachPopstate(page, { delay = 0, maxScrollTop = Infinity } = {}) {
    page.window.addEventListener('popstate', () => {
        setTimeout(() => {
            const fresh = page.document.createElement('div');
            fresh.className = 'season-scroller';
            let top = 0;
            Object.defineProperty(fresh, 'scrollTop', {
                configurable: true,
                get: () => top,
                set: value => { top = Math.max(0, Math.min(value, maxScrollTop)); },
            });
            scroller(page).replaceWith(fresh);
        }, delay);
    });
}

async function openScrolledSeasonPage(t, scrollTop) {
    const url = `${ORIGIN}/v/tv/season/${GUID}`;
    const page = await openWebUiPage(t, { url, html: SCROLLER_HTML });
    scroller(page).scrollTop = scrollTop;
    return page;
}

test('refreshing the web UI scrolls the remounted page back to where the user was', async t => {
    const page = await openScrolledSeasonPage(t, 640);
    remountScrollerAfterEachPopstate(page, { delay: 20 });

    page.push('web-ui-refresh');
    await new Promise(resolve => setTimeout(resolve, 100));

    assert.equal(scroller(page).scrollTop, 640);
    assert.deepEqual(page.logs('warn'), []);
});

test('a page too short for the old position scrolls as far as it can and is then left alone', async t => {
    const page = await openScrolledSeasonPage(t, 640);
    remountScrollerAfterEachPopstate(page, { delay: 20, maxScrollTop: 150 });

    page.push('web-ui-refresh');
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(scroller(page).scrollTop, 150);

    await new Promise(resolve => setTimeout(resolve, 3200));
    page.window.dispatchEvent(new page.window.PopStateEvent('popstate'));
    await new Promise(resolve => setTimeout(resolve, 100));

    assert.equal(scroller(page).scrollTop, 0);
    assert.deepEqual(page.logs('warn'), []);
});

test('a page whose scroll container never comes back is refreshed without a warning', async t => {
    const page = await openScrolledSeasonPage(t, 640);
    page.window.addEventListener('popstate', () => scroller(page)?.remove());

    page.push('web-ui-refresh');
    await new Promise(resolve => setTimeout(resolve, 100));

    assert.equal(scroller(page), null);
    assert.equal(page.window.location.pathname, `/v/tv/season/${GUID}`);
    assert.deepEqual(page.logs('warn'), []);
});

test('refreshing the web UI on a page it does not refresh leaves the scroll position alone', async t => {
    const page = await openWebUiPage(t, { url: `${ORIGIN}/v/favorite`, html: SCROLLER_HTML });
    scroller(page).scrollTop = 640;
    remountScrollerAfterEachPopstate(page);

    page.push('web-ui-refresh');
    await new Promise(resolve => setTimeout(resolve, 100));

    assert.equal(scroller(page).scrollTop, 640);
});
