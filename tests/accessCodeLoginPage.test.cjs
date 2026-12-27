const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loginPage = fs.readFileSync(path.join(__dirname, '../resource/login/index.html'), 'utf8');

test('login page exposes an optional password-style access-code control', () => {
    assert.match(loginPage, /<label for="accessCode">访问码（可选）<\/label>/);
    assert.match(loginPage, /<input type="password" id="accessCode"[^>]+autocomplete="off"/);
    assert.match(loginPage, /id="accessCodeToggle"[^>]+title="显示访问码"/);
});

test('every login page link opens through the GitHub-only external link handler', () => {
    const anchors = loginPage.match(/<a\s[^>]*>/g);

    assert.ok(anchors.length > 0);
    for (const anchor of anchors) {
        assert.match(anchor, /class="github-link"/);
        const target = new URL(anchor.match(/href="([^"]+)"/)[1]);
        assert.equal(target.protocol, 'https:');
        assert.equal(target.hostname, 'github.com');
    }
});
