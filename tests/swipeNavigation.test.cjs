const test = require('node:test');
const assert = require('node:assert/strict');
const { openWebUiPage } = require('./helpers/webUiPage.cjs');

const WEB_UI_URL = 'https://nas.example:5667/v/movie/123';
const LOGIN_URL = 'file:///C:/app/resource/login/index.html';

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function setHorizontalOverflow(element, { scrollWidth, clientWidth }) {
    Object.defineProperty(element, 'scrollWidth', { configurable: true, value: scrollWidth });
    Object.defineProperty(element, 'clientWidth', { configurable: true, value: clientWidth });
}

test('slow drag and hold never triggers while fingers remain on trackpad and navigates on finger lift', async (t) => {
    const page = await openWebUiPage(t, {
        url: WEB_UI_URL,
        html: '<main id="content">Movie</main>',
        navigationState: { canGoBack: true, canGoForward: false },
    });

    for (const deltaX of [-20, -20, -20, -20, -20, -18, -16, -14, -12, -10]) {
        page.wheel('#content', { deltaX, deltaY: 0 });
    }
    const indicator = page.document.getElementById('fntv-swipe-indicator');
    assert.ok(indicator);
    assert.equal(indicator.dataset.visible, 'true');
    assert.equal(indicator.dataset.direction, 'back');
    assert.equal(indicator.dataset.ready, 'true');

    await delay(250);
    assert.deepEqual(page.navigations(), []);
    assert.equal(indicator.dataset.visible, 'true');

    page.push('swipe-gesture-end');
    assert.deepEqual(page.navigations(), ['back']);

    for (let i = 0; i < 6; i += 1) {
        await delay(90);
        page.wheel('#content', { deltaX: -80, deltaY: 0 });
    }
    assert.deepEqual(page.navigations(), ['back']);
    assert.equal(indicator.dataset.visible, 'false');
});

test('constant fast drag without lifting does not trigger, while fast fling decay triggers immediately and absorbs tail', async (t) => {
    const page = await openWebUiPage(t, {
        url: WEB_UI_URL,
        html: '<main id="content">Movie</main>',
        navigationState: { canGoBack: true, canGoForward: false },
    });

    for (let i = 0; i < 6; i += 1) {
        page.wheel('#content', { deltaX: -35, deltaY: 0 });
    }
    assert.deepEqual(page.navigations(), []);

    for (const deltaX of [-48, -42, -37, -33, -29, -25]) {
        page.wheel('#content', { deltaX, deltaY: 0 });
    }
    assert.deepEqual(page.navigations(), ['back']);

    for (let i = 0; i < 6; i += 1) {
        await delay(90);
        page.wheel('#content', { deltaX: -12, deltaY: 0 });
    }
    assert.deepEqual(page.navigations(), ['back']);
});

test('interrupted speed spike and multi-frame detecting sum do not trigger fast fling without lifting', async (t) => {
    const page = await openWebUiPage(t, {
        url: WEB_UI_URL,
        html: '<main id="content">Movie</main>',
        navigationState: { canGoBack: true, canGoForward: false },
    });

    for (const deltaX of [-32, -10, -15, -15, -14, -13, -12, -11, -10]) {
        page.wheel('#content', { deltaX, deltaY: 0 });
    }
    assert.deepEqual(page.navigations(), []);

    page.window.dispatchEvent(new page.window.Event('blur'));

    for (const deltaX of [-7, -22, -21, -20, -19, -18, -17, -16]) {
        page.wheel('#content', { deltaX, deltaY: 0 });
    }
    assert.deepEqual(page.navigations(), []);
});

test('two-finger swipe left triggers forward navigation on finger lift when canGoForward is true', async (t) => {
    const page = await openWebUiPage(t, {
        url: WEB_UI_URL,
        html: '<main id="content">Movie</main>',
        navigationState: { canGoBack: false, canGoForward: false },
    });

    page.wheel('#content', { deltaX: 160, deltaY: 0 });
    page.push('swipe-gesture-end');
    assert.deepEqual(page.navigations(), []);
    assert.equal(page.document.getElementById('fntv-swipe-indicator'), null);

    await delay(180);
    page.push('navigation-state', { canGoBack: false, canGoForward: true });
    page.wheel('#content', { deltaX: 160, deltaY: 0 });
    const indicator = page.document.getElementById('fntv-swipe-indicator');
    assert.equal(indicator.dataset.visible, 'true');
    assert.equal(indicator.dataset.direction, 'forward');
    assert.equal(indicator.dataset.ready, 'true');
    assert.deepEqual(page.navigations(), []);

    page.push('swipe-gesture-end');
    assert.deepEqual(page.navigations(), ['forward']);
});

test('pulling back below threshold before finger lift cancels navigation and locks trailing momentum', async (t) => {
    const page = await openWebUiPage(t, {
        url: WEB_UI_URL,
        html: '<main id="content">Movie</main>',
        navigationState: { canGoBack: true, canGoForward: true },
    });

    page.wheel('#content', { deltaX: -150, deltaY: 0 });
    page.wheel('#content', { deltaX: 100, deltaY: 0 });
    const indicator = page.document.getElementById('fntv-swipe-indicator');
    assert.equal(indicator.dataset.ready, 'false');

    page.push('swipe-gesture-end');
    assert.deepEqual(page.navigations(), []);
    assert.equal(indicator.dataset.visible, 'false');

    page.wheel('#content', { deltaX: -150, deltaY: 0 });
    page.push('swipe-gesture-end');
    assert.deepEqual(page.navigations(), []);
});

test('blocks swipe navigation inside horizontally overflowing containers but allows non-overflowing auto containers', async (t) => {
    const page = await openWebUiPage(t, {
        url: WEB_UI_URL,
        html: `
            <div id="rail" style="overflow-x: auto"><span id="poster">Poster</span></div>
            <div id="short-rail" style="overflow-x: auto"><span id="short-poster">Poster</span></div>
        `,
        navigationState: { canGoBack: true, canGoForward: true },
    });

    setHorizontalOverflow(page.document.getElementById('rail'), { scrollWidth: 800, clientWidth: 400 });
    setHorizontalOverflow(page.document.getElementById('short-rail'), { scrollWidth: 400, clientWidth: 400 });

    page.wheel('#poster', { deltaX: -160, deltaY: 0 });
    page.push('swipe-gesture-end');
    assert.deepEqual(page.navigations(), []);

    await delay(180);
    page.wheel('#short-poster', { deltaX: -160, deltaY: 0 });
    page.push('swipe-gesture-end');
    assert.deepEqual(page.navigations(), ['back']);
});

test('ignores swipes during fullscreen, with modifier keys, or when vertical scrolling dominates', async (t) => {
    const page = await openWebUiPage(t, {
        url: WEB_UI_URL,
        html: '<main id="content">Movie</main>',
        navigationState: { canGoBack: true, canGoForward: true },
    });

    Object.defineProperty(page.document, 'fullscreenElement', {
        configurable: true,
        get: () => page.document.getElementById('content'),
    });
    page.wheel('#content', { deltaX: -160, deltaY: 0 });
    page.push('swipe-gesture-end');
    assert.deepEqual(page.navigations(), []);

    await delay(180);
    Object.defineProperty(page.document, 'fullscreenElement', { configurable: true, get: () => null });
    page.wheel('#content', { deltaX: -160, deltaY: 0, shiftKey: true });
    page.wheel('#content', { deltaX: -160, deltaY: 0 });
    page.push('swipe-gesture-end');
    assert.deepEqual(page.navigations(), []);

    await delay(180);
    page.wheel('#content', { deltaX: -2, deltaY: 0 });
    page.wheel('#content', { deltaX: -20, deltaY: 80 });
    page.wheel('#content', { deltaX: -160, deltaY: 0 });
    page.push('swipe-gesture-end');
    assert.deepEqual(page.navigations(), []);
});

test('hides indicator immediately if navigation state disables the active direction or window blurs mid-swipe', async (t) => {
    const page = await openWebUiPage(t, {
        url: WEB_UI_URL,
        html: '<main id="content">Movie</main>',
        navigationState: { canGoBack: true, canGoForward: false },
    });

    page.wheel('#content', { deltaX: -150, deltaY: 0 });
    const indicator = page.document.getElementById('fntv-swipe-indicator');
    assert.equal(indicator.dataset.visible, 'true');

    page.window.dispatchEvent(new page.window.Event('blur'));
    assert.equal(indicator.dataset.visible, 'false');
    page.push('swipe-gesture-end');
    assert.deepEqual(page.navigations(), []);

    page.wheel('#content', { deltaX: -80, deltaY: 0 });
    assert.equal(indicator.dataset.visible, 'true');

    page.push('navigation-state', { canGoBack: false, canGoForward: false });
    assert.equal(indicator.dataset.visible, 'false');

    page.wheel('#content', { deltaX: -100, deltaY: 0 });
    page.push('swipe-gesture-end');
    assert.deepEqual(page.navigations(), []);
});

test('login page never activates swipe navigation or queries navigation state', async (t) => {
    const page = await openWebUiPage(t, {
        url: LOGIN_URL,
        html: '<main id="login">Login</main>',
        navigationState: { canGoBack: true, canGoForward: true },
    });

    assert.equal(page.sentChannels().includes('get-navigation-state'), false);
    page.wheel('#login', { deltaX: -160, deltaY: 0 });
    page.push('swipe-gesture-end');
    assert.deepEqual(page.navigations(), []);
});
