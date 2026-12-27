const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');

function createFakeWebContents(initialUrl = '') {
    const emitter = new EventEmitter();
    let entries = initialUrl ? [initialUrl] : [];
    let index = entries.length - 1;
    let clearedCount = 0;
    const calls = [];

    const navigationHistory = {
        canGoBack: () => index > 0,
        canGoForward: () => index >= 0 && index < entries.length - 1,
        goBack() {
            calls.push('goBack');
            if (index > 0) index -= 1;
        },
        goForward() {
            calls.push('goForward');
            if (index < entries.length - 1) index += 1;
        },
        clear() {
            clearedCount += 1;
            entries = index >= 0 ? [entries[index]] : [];
            index = entries.length - 1;
        },
    };

    const webContents = Object.assign(emitter, {
        navigationHistory,
        isDestroyed: () => false,
        getURL: () => (index >= 0 ? entries[index] : ''),
    });

    function navigate(url, { inPage = false, isMainFrame = true } = {}) {
        if (isMainFrame) {
            entries = entries.slice(0, index + 1);
            entries.push(url);
            index = entries.length - 1;
        }
        if (inPage) {
            emitter.emit('did-navigate-in-page', {}, url, isMainFrame);
        } else {
            emitter.emit('did-navigate', {}, url);
        }
    }

    return {
        webContents,
        navigate,
        calls,
        clearedCount: () => clearedCount,
    };
}

const { LOGIN_PAGE_PATH } = require('../dest/main/common/loginPage.js');
const LOGIN_URL = pathToFileURL(LOGIN_PAGE_PATH).href;

test('clears navigation history when switching between login page and web UI', () => {
    const { attachSwipeNavigation } = require('../dest/main/common/swipeNavigation.js');
    const fake = createFakeWebContents();
    const pushed = [];
    attachSwipeNavigation(fake.webContents, {
        pushState: (state) => pushed.push(state),
        pushGestureEnd() {},
    });

    fake.navigate(LOGIN_URL);
    assert.equal(fake.clearedCount(), 0);
    assert.deepEqual(pushed, []);

    fake.navigate('https://nas.example/v');
    assert.equal(fake.clearedCount(), 1);
    assert.deepEqual(pushed, [{ canGoBack: false, canGoForward: false }]);

    fake.navigate('https://nas.example/v/movie/1', { inPage: true });
    assert.equal(fake.clearedCount(), 1);
    assert.deepEqual(pushed.at(-1), { canGoBack: true, canGoForward: false });

    fake.navigate('https://nas.example/v/iframe', { inPage: true, isMainFrame: false });
    assert.equal(pushed.length, 2);

    fake.navigate(LOGIN_URL);
    assert.equal(fake.clearedCount(), 2);
    assert.equal(pushed.length, 2);
});

test('forwards gestureFlingStart and gestureScrollEnd input events only on web UI', () => {
    const { attachSwipeNavigation } = require('../dest/main/common/swipeNavigation.js');
    const fake = createFakeWebContents();
    let gestureEnds = 0;
    attachSwipeNavigation(fake.webContents, {
        pushState() {},
        pushGestureEnd: () => { gestureEnds += 1; },
    });

    fake.navigate(LOGIN_URL);
    fake.webContents.emit('input-event', {}, { type: 'gestureFlingStart' });
    fake.webContents.emit('input-event', {}, { type: 'gestureScrollEnd' });
    assert.equal(gestureEnds, 0);

    fake.navigate('https://nas.example/v');
    fake.webContents.emit('input-event', {}, { type: 'mouseMove' });
    fake.webContents.emit('input-event', {}, { type: 'gestureScrollUpdate' });
    assert.equal(gestureEnds, 0);

    fake.webContents.emit('input-event', {}, { type: 'gestureFlingStart' });
    fake.webContents.emit('input-event', {}, { type: 'gestureScrollEnd' });
    assert.equal(gestureEnds, 2);
});

test('navigateHistory only invokes goBack or goForward when the direction is available', () => {
    const { navigateHistory, readNavigationState } = require('../dest/main/common/swipeNavigation.js');
    const fake = createFakeWebContents('https://nas.example/v');

    assert.deepEqual(readNavigationState(fake.webContents), { canGoBack: false, canGoForward: false });
    navigateHistory(fake.webContents, 'back');
    navigateHistory(fake.webContents, 'forward');
    assert.deepEqual(fake.calls, []);

    fake.navigate('https://nas.example/v/movie/1', { inPage: true });
    assert.deepEqual(readNavigationState(fake.webContents), { canGoBack: true, canGoForward: false });
    navigateHistory(fake.webContents, 'back');
    assert.deepEqual(fake.calls, ['goBack']);
    assert.deepEqual(readNavigationState(fake.webContents), { canGoBack: false, canGoForward: true });

    navigateHistory(fake.webContents, 'forward');
    assert.deepEqual(fake.calls, ['goBack', 'goForward']);
    assert.deepEqual(readNavigationState(fake.webContents), { canGoBack: true, canGoForward: false });
});
