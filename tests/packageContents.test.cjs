const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { platformBehavior } = require('../dest/public/platform/index.js');

const ROOT = path.join(__dirname, '..');
const { build } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

test('the package ships every icon the window and tray load and no other build resource', () => {
    const shipped = build.files.filter((entry) => entry.startsWith('build/'));
    const needed = new Set(['icon.png']);
    for (const platform of ['win32', 'darwin', 'linux']) {
        const behavior = platformBehavior(platform);
        needed.add(behavior.windowIcon);
        needed.add(behavior.tray.icon.file);
        if (behavior.tray.icon.template) {
            needed.add(behavior.tray.icon.file.replace(/\.png$/, '@2x.png'));
        }
    }
    assert.deepEqual([...shipped].sort(), [...needed].map((file) => `build/${file}`).sort());
    assert.ok(!build.files.includes('build'));
    for (const entry of shipped) {
        assert.ok(fs.existsSync(path.join(ROOT, entry)), entry);
    }
});

test('the package keeps the Chinese locales and the en-US fallback', () => {
    assert.deepEqual(build.electronLanguages, ['zh-CN', 'zh-TW', 'en-US']);
});
