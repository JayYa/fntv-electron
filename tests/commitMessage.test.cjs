const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { validateMessage } = require('../scripts/check-commit-message.cjs');

const script = path.resolve(__dirname, '..', 'scripts', 'check-commit-message.cjs');

function checkTitle(title) {
    return validateMessage(`${title}\n`, '标题');
}

function checkMessageFile(_t, message) {
    return validateMessage(message, '提交信息');
}

test('CLI reads a title from stdin and a commit message from a file', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fntv-commit-msg-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'COMMIT_EDITMSG');
    fs.writeFileSync(file, 'fix: 下载代理默认关闭\n');

    assert.equal(spawnSync(process.execPath, [script, '-'], { input: 'feat: 播放：详情页播放键改用 MPV\n', encoding: 'utf8' }).status, 0);
    assert.equal(spawnSync(process.execPath, [script, file], { encoding: 'utf8' }).status, 0);
});

test('conventional titles are accepted, internal types with or without scope', () => {
    for (const title of [
        'feat: 播放：详情页播放键改用 MPV',
        'fix: 修复托盘菜单不刷新',
        'perf: 减少海报重复加载',
        'feat!: 移除旧路由标记',
        'chore(main): release 2.7.0',
        'refactor(preload): 共用详情路由识别',
    ]) {
        assert.equal(checkTitle(title).status, 0, title);
    }
});

test('titles without a known type or description are rejected with a hint', () => {
    for (const title of ['更新代码', '[update] version', 'feature: 新增设置', 'fix:缺空格', 'fix(): 空 scope', 'fix: ']) {
        const result = checkTitle(title);
        assert.equal(result.status, 1, title);
        assert.match(result.stderr, /用户可见的更新日志/, title);
    }
});

test('release types with a CI, build or test scope are rejected in titles and commit messages', (t) => {
    for (const title of [
        'feat(ci): 新增 pnpm run check 作为统一验证入口',
        'fix(build): compile 前清空 dest',
        'perf(test): 并行跑测试',
        'fix(tests): 修正断言',
        'feat(CI)!: 改用新 runner',
    ]) {
        const result = checkTitle(title);
        assert.equal(result.status, 1, title);
        assert.match(result.stderr, /不进 release/, title);
        assert.match(result.stderr, /ci:、build:、test:/, title);
        assert.equal(checkMessageFile(t, `${title}\n`).status, 1, title);
    }
});

test('internal types keep their scopes', () => {
    for (const title of [
        'ci: 新增 pnpm run check 作为统一验证入口',
        'build: 删除 packaging 缓存链',
        'test: 三平台未打包启动检查',
        'chore(ci): 更新 action 版本',
        'ci(test): 调整超时',
    ]) {
        assert.equal(checkTitle(title).status, 0, title);
    }
});

test('release types with any scope are rejected because release-please prints it as a changelog prefix', (t) => {
    for (const title of [
        'feat(playback): MPV 播放结束后刷新网页端',
        'fix(preload): 换页后的详情页播放键照常接管',
        'perf(media): 减少海报重复加载',
        'fix(deps): update all non-major dependencies',
        'feat(deps)!: 升级 Electron 到 45',
    ]) {
        const result = checkTitle(title);
        assert.equal(result.status, 1, title);
        assert.match(result.stderr, /\*\*scope:\*\*/, title);
        assert.match(result.stderr, /feat: 播放：/, title);
        assert.equal(checkMessageFile(t, `${title}
`).status, 1, title);
    }
});

test('commit-msg hook reads the first non-comment line', (t) => {
    const message = '# Please enter the commit message\n\nfix: 下载代理默认关闭\n\n正文\n';

    assert.equal(checkMessageFile(t, message).status, 0);
});

test('commit-msg hook lets git-generated merge, revert and autosquash messages through', (t) => {
    for (const message of [
        "Merge branch 'main' into t3/release",
        'Revert "feat(player): 详情页播放键改用 MPV"',
        'fixup! fix(updater): 下载代理默认关闭',
    ]) {
        assert.equal(checkMessageFile(t, message).status, 0, message);
    }
});

test('commit-msg hook rejects an empty message', (t) => {
    assert.equal(checkMessageFile(t, '# only comments\n').status, 1);
});
