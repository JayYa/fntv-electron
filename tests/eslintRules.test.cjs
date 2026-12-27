const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ESLint } = require('eslint');

const ROOT = path.join(__dirname, '..');
const eslint = new ESLint({ cwd: ROOT, overrideConfig: { rules: { 'local/no-comments': 'off' } } });
const eslintWithComments = new ESLint({ cwd: ROOT });

async function messagesFor(code, filePath = 'src/main/example.ts') {
    const [result] = await eslint.lintText(code, { filePath });
    return result.messages.map((message) => message.message);
}

test('electron-free rules reject electron, logger and main-layer imports in core/proxy and allow Node/npm/core', async () => {
    const core = 'src/modules/fn_api/core/example.ts';
    const proxy = 'src/modules/proxy_service/example.ts';
    for (const [file, code] of [
        [core, "import { app } from 'electron';\nexport const a = app;\n"],
        [core, "import log from '../../logger';\nexport const l = log;\n"],
        [core, "import { request } from '../request';\nexport const r = request;\n"],
        [core, "export * from '../api';\n"],
        [proxy, "import { net } from 'electron';\nexport const n = net;\n"],
        [proxy, "import log from '../logger';\nexport const l = log;\n"],
        [proxy, "import { ApiService } from '../fn_api/api';\nexport const s = ApiService;\n"],
        [proxy, "import { isTrusted } from '../cert_trust';\nexport const t = isTrusted;\n"],
    ]) {
        const messages = await messagesFor(code, file);
        assert.ok(messages.some((message) => message.includes('electron')), `${file}: ${messages.join('\n') || '(no messages)'}`);
    }
    assert.deepEqual(await messagesFor("import * as http from 'node:http';\nimport semver from 'semver';\nimport { TtlCache } from './ttlCache';\nexport const x = [http, semver, TtlCache];\n", core), []);
    assert.deepEqual(await messagesFor("import { TtlCache } from '../fn_api/core/ttlCache';\nimport { forward } from './forward';\nexport const x = [TtlCache, forward];\n", proxy), []);
    assert.deepEqual(await messagesFor("import { app } from 'electron';\nimport log from '../logger';\nexport const x = [app, log];\n", 'src/modules/fn_api/example.ts'), []);
});

test('IPC rules confine ipcMain/push/ipcRenderer to the IPC adapter and preload helper', async () => {
    for (const method of ['handle', 'on', 'once']) {
        const code = `import { ipcMain } from 'electron';\nipcMain.${method}('channel', () => undefined);\n`;
        const messages = await messagesFor(code, 'src/main/example.ts');
        assert.ok(messages.some((message) => message.includes('src/main/ipc/adapter.ts')), messages.join('\n'));
    }
    assert.deepEqual(await messagesFor("import { ipcMain } from 'electron';\nipcMain.handle('channel', () => undefined);\n", 'src/main/ipc/adapter.ts'), []);
    assert.deepEqual(await messagesFor("import { ipcMain } from 'electron';\nipcMain.removeAllListeners('channel');\n", 'src/main/example.ts'), []);

    for (const call of ["window.webContents.send('channel', 1)", "webContents.send('channel', 1)", "event.sender.send('channel', 1)", "event.reply('channel', 1)"]) {
        const code = `export function pushIt(window: any, webContents: any, event: any): void {\n    ${call};\n}\n`;
        const messages = await messagesFor(code, 'src/main/example.ts');
        assert.ok(messages.some((message) => message.includes('push')), messages.join('\n'));
        assert.deepEqual((await messagesFor(code, 'src/main/ipc/adapter.ts')).filter((message) => message.includes('push')), []);
    }

    for (const method of ['send', 'invoke', 'on', 'once', 'off']) {
        const code = `import { ipcRenderer } from 'electron';\nipcRenderer.${method}('channel', () => undefined);\n`;
        const messages = await messagesFor(code, 'src/preload/plugins/example.ts');
        assert.ok(messages.some((message) => message.includes('src/preload/core/ipc.ts')), messages.join('\n'));
        assert.deepEqual(await messagesFor(code, 'src/preload/core/ipc.ts'), []);
    }
});

test('nas/no-address-log rejects raw NAS addresses in log calls and allows masked/non-address values', async () => {
    async function addressMessages(code) {
        const [result] = await eslint.lintText(`import * as log from './logger';\n${code}\n`, { filePath: 'src/main/example.ts' });
        return result.messages.filter((message) => message.ruleId === 'nas/no-address-log').map((message) => message.message);
    }
    for (const [shape, code] of Object.entries({
        'template literal': 'log.info(`登录 ${baseUrl}`);',
        'extra argument': "log.warn('无效的域名格式:', domain);",
        'object property value': "log.info('已建立当前登录', { domain: baseUrl });",
        'member property': 'log.error(`授权失败 ${trust.targetOrigin}`);',
        'URL host': 'log.info(`主机 ${new URL(url).host}`);',
        'string concatenation': "log.info('主机 ' + nasHost);",
        'injected logger': 'context.log.warn(`重定向到 ${newBaseUrl}`);',
        'named logger': 'logger.info(`信任 ${hostname}`);',
    })) {
        const messages = await addressMessages(code);
        assert.equal(messages.length, 1, `${shape}: ${messages.join('\n')}`);
        assert.match(messages[0], /完整 NAS 地址不进日志/);
    }
    for (const [shape, code] of Object.entries({
        'comparison result': 'log.info(`已确认目标: ${trust.targetOrigin !== null}`);',
        'masking function': 'log.info(`域名 ${maskDomain(domain)}`);',
        'describe function': 'log.warn(`重定向 ${describeOriginChange(baseUrl, newBaseUrl)}`);',
        'object key only': "log.info('已建立当前登录', { domain: true });",
        'plural collection': 'log.info(`加载了 ${trustedHosts.size} 个信任主机`);',
        'not a logger': 'console.info(`x ${baseUrl}`); cache.info(baseUrl);',
    })) {
        assert.deepEqual(await addressMessages(code), [], shape);
    }
});

test('local/no-comments rejects line and block comments while allowing ESLint directives', async () => {
    const [bad] = await eslintWithComments.lintText('// 说明\nconst a = 1; /* 尾注 */\nexport { a };\n', { filePath: 'src/main/example.ts' });
    const commentMessages = bad.messages.filter((message) => message.ruleId === 'local/no-comments');
    assert.equal(commentMessages.length, 2);
    assert.match(commentMessages[0].message, /ADR-0007/);

    const [ok] = await eslintWithComments.lintText('/* exported restoreFocus */\n/* global window */\nfunction restoreFocus() { return window; }\n', { filePath: 'resource/login/example.js' });
    assert.deepEqual(ok.messages.filter((message) => message.ruleId === 'local/no-comments'), []);
});

test('platform rules confine platform reads and comparisons to src/public/platform/index.ts', async () => {
    const PLATFORM_INDEX = 'src/public/platform/index.ts';
    for (const [name, code] of Object.entries({
        'namespace import os.platform()': "import * as os from 'os';\nexport const p = os.platform();\n",
        'namespace import node:os os.arch()': "import * as os from 'node:os';\nexport const a = os.arch();\n",
        'default import os.platform()': "import os from 'os';\nexport const p = os.platform();\n",
        'namespace import under another name': "import * as nodeOs from 'os';\nexport const p = nodeOs.platform();\n",
        'default import under another name': "import system from 'node:os';\nexport const a = system.arch();\n",
        'named import platform': "import { platform } from 'os';\nexport const p = platform();\n",
        'renamed named import arch': "import { arch as cpu } from 'node:os';\nexport const a = cpu();\n",
        'require(os).platform()': "export const p = require('os').platform();\n",
        'destructured require arch': "const { arch } = require('node:os');\nexport const a = arch();\n",
        'process.platform': 'export const p = process.platform;\n',
        'navigator.platform': "export const isMac = navigator.platform.startsWith('Mac');\n",
        'comparing currentPlatform() at the call site': "import { currentPlatform } from '../public/platform';\nexport const w = currentPlatform() === 'win32';\n",
        'comparing currentArch() at the call site': "import { currentArch } from '../public/platform';\nexport const a = currentArch() === 'arm64';\n",
        'comparing a stored platform': "import { currentPlatform } from '../public/platform';\nconst p = currentPlatform();\nexport const w = p === 'win32';\n",
        'comparing a platform on the right': "export function f(p: string): boolean { return 'darwin' !== p; }\n",
        'switching on a platform': "export function f(p: string): number { switch (p) { case 'linux': return 1; default: return 0; } }\n",
    })) {
        const messages = await messagesFor(code);
        assert.ok(messages.some((message) => message.includes('src/public/platform')), `${name}: ${messages.join('\n')}`);
    }
    assert.deepEqual(await messagesFor("import { currentPlatform, platformBehavior } from '../public/platform';\nexport const b = platformBehavior(currentPlatform());\n"), []);
    assert.deepEqual(await messagesFor("export function f(t: string): boolean { return t === 'hiddenInset'; }\n"), []);
    assert.deepEqual(await messagesFor("import * as os from 'os';\nexport const h = os.homedir();\n"), []);
    assert.deepEqual(await messagesFor("import { tmpdir } from 'node:os';\nexport const t = tmpdir();\n"), []);
    assert.deepEqual(await messagesFor("import * as os from 'os';\nexport const p = os.platform();\n", PLATFORM_INDEX), []);
    assert.ok((await messagesFor('module.exports = {};\n', PLATFORM_INDEX)).some((m) => m.includes('module.exports')));
    assert.ok((await messagesFor("export const w = process.platform === 'win32';\n", PLATFORM_INDEX)).some((m) => m.includes('src/public/platform')));
    assert.ok((await messagesFor('export const p = process.platform;\n', 'src/public/platform/win32.ts')).some((m) => m.includes('src/public/platform')));
});

test('quit rules confine before-quit and system shutdown listeners to quitCoordinator', async () => {
    const COORDINATOR = 'src/modules/quit/quitCoordinator.ts';
    for (const [name, code] of Object.entries({
        'app.on': "import { app } from 'electron';\napp.on('before-quit', () => {});\n",
        'app.once': "import { app } from 'electron';\napp.once('before-quit', () => {});\n",
        'app.prependListener': "import { app } from 'electron';\napp.prependListener('before-quit', () => {});\n",
        'app.prependOnceListener': "import { app } from 'electron';\napp.prependOnceListener('before-quit', () => {});\n",
        'app.addListener': "import { app } from 'electron';\napp.addListener('before-quit', () => {});\n",
        'electron.app.on': "import * as electron from 'electron';\nelectron.app.on('before-quit', () => {});\n",
        'template literal': "import { app } from 'electron';\napp.on(`before-quit`, () => {});\n",
        'win.on session-end': "declare const win: Electron.BrowserWindow;\nwin.on('session-end', () => {});\n",
        'win.once session-end': 'declare const win: Electron.BrowserWindow;\nwin.once(`session-end`, () => {});\n',
        'powerMonitor.on shutdown': "import { powerMonitor } from 'electron';\npowerMonitor.on('shutdown', () => {});\n",
        'electron.powerMonitor.prependListener shutdown': "import * as electron from 'electron';\nelectron.powerMonitor.prependListener('shutdown', () => {});\n",
    })) {
        const messages = await messagesFor(code);
        assert.ok(messages.some((message) => message.includes('quitCoordinator')), `${name}: ${messages.join('\n') || '没有报错'}`);
    }
    assert.deepEqual(await messagesFor("import { app, powerMonitor } from 'electron';\ndeclare const win: Electron.BrowserWindow;\napp.on('before-quit', () => {});\nwin.on('session-end', () => {});\npowerMonitor.on('shutdown', () => {});\n", COORDINATOR), []);
    assert.deepEqual(await messagesFor("import { app } from 'electron';\nimport { EventEmitter } from 'node:events';\napp.on('window-all-closed', () => {});\napp.once('will-quit', () => {});\nnew EventEmitter().on('shutdown', () => {});\n"), []);

    const QUIT_EVENT_STRINGS = [/before-quit/, /session-end/, /(['"`])shutdown\1/];
    const files = fs.readdirSync(path.join(ROOT, 'src'), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.relative(ROOT, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
        .filter((file) => file !== COORDINATOR)
        .filter((file) => QUIT_EVENT_STRINGS.some((pattern) => pattern.test(fs.readFileSync(path.join(ROOT, file), 'utf8'))));
    assert.deepEqual(files, []);
});

test('webRequest rules confine webRequest.onBeforeRequest to webUiSession.ts while keeping other restrictions', async () => {
    const LISTENER = "import { session } from 'electron';\nsession.defaultSession.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (_details, callback) => callback({}));\n";
    for (const filePath of ['src/main/example.ts', 'src/modules/quit/quitCoordinator.ts', 'src/public/platform/index.ts']) {
        const messages = await messagesFor(LISTENER, filePath);
        assert.ok(messages.some((message) => message.includes('webUiSession.ts')), `${filePath}: ${messages.join('\n')}`);
    }
    assert.deepEqual(await messagesFor(LISTENER, 'src/main/common/webUiSession.ts'), []);
    const quitMessages = await messagesFor("import { app } from 'electron';\napp.on('before-quit', () => undefined);\n", 'src/main/common/webUiSession.ts');
    assert.ok(quitMessages.some((message) => message.includes('before-quit')), quitMessages.join('\n'));
});
