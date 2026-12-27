const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { UPDATE_FEED_URL, UPDATE_METADATA } = require('./helpers/updateFeed.cjs');

const root = path.resolve(__dirname, '..');
const read = (...segments) => fs.readFileSync(path.join(root, ...segments), 'utf8');

function stableIdentifiersSection() {
    const standards = read('CODING_STANDARDS.md');
    const start = standards.indexOf('## 稳定标识');
    assert.notEqual(start, -1, 'CODING_STANDARDS.md 没有「稳定标识」一节');
    const end = standards.indexOf('\n## ', start + 1);
    return standards.slice(start, end === -1 ? undefined : end);
}

test('the stable identifiers table lists the update feed and every update metadata file', () => {
    const section = stableIdentifiersSection();
    assert.ok(section.includes('`releases/latest/download/`'), '稳定标识表没有登记更新源 releases/latest/download/');
    assert.ok(section.includes(UPDATE_FEED_URL), '稳定标识表里的更新源地址和固定值不一致');
    for (const name of UPDATE_METADATA) {
        assert.ok(section.includes(`\`${name}\``), `稳定标识表没有登记 ${name}`);
    }
});
