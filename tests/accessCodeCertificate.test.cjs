const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const APP = path.join(__dirname, 'helpers', 'accessCodeCertificateApp.cjs');
const RESULT_LINE_TIMEOUT_MS = 20000;
const TEARDOWN_TIMEOUT_MS = 120000;
const OWN_PROCESS_GROUP = process.platform !== 'win32';
const launches = [];

test.after(async () => {
    await Promise.all(launches.map(launch => launch.stopped));
    for (const { userData } of launches) {
        fs.rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
}, { timeout: TEARDOWN_TIMEOUT_MS });

async function stopProcessTree(child, closed) {
    if (child.exitCode === null && child.signalCode === null) {
        if (process.platform === 'win32') {
            await once(spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }), 'close');
        } else {
            process.kill(-child.pid, 'SIGKILL');
        }
    }
    await closed;
}

function readResultLine(child) {
    return new Promise((resolve, reject) => {
        let stdout = '';
        let stderr = '';
        const fail = message => {
            clearTimeout(timer);
            reject(new Error(`${message}\nstdout:\n${stdout}\nstderr:\n${stderr}`));
        };
        const timer = setTimeout(() => fail(`Electron 在 ${RESULT_LINE_TIMEOUT_MS}ms 内没有输出结果`), RESULT_LINE_TIMEOUT_MS);
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.stdout.on('data', chunk => {
            stdout += chunk;
            const line = stdout.split('\n').slice(0, -1).find(entry => entry.startsWith('{'));
            if (line) {
                clearTimeout(timer);
                resolve(line);
            }
        });
        child.once('error', error => fail(`Electron 启动失败：${error.message}`));
        child.once('close', (code, signal) => fail(`Electron 没有输出结果就退出了（code ${code}，signal ${signal}）`));
    });
}

async function runElectron(scenario) {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'fntv-access-code-cert-'));
    const args = process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=headless', APP] : [APP];
    const env = { ...process.env, FNTV_ACCESS_CODE_SCENARIO: JSON.stringify({ userData, ...scenario }) };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(require('electron'), args, { env, stdio: ['ignore', 'pipe', 'pipe'], detached: OWN_PROCESS_GROUP });
    const closed = once(child, 'close').catch(() => undefined);
    const launch = { userData, stopped: closed };
    launches.push(launch);
    try {
        return JSON.parse(await readResultLine(child));
    } finally {
        launch.stopped = stopProcessTree(child, closed);
    }
}

test('access code verification on an untrusted certificate asks once and passes after the user trusts it', async () => {
    const { attempts, dialogs } = await runElectron({ answers: ['trust'], attempts: 1 });

    assert.deepEqual(attempts, [{ ok: true, cookie: 'access-session=granted' }]);
    assert.deepEqual(dialogs, ['证书安全警告']);
});

test('cancelling the certificate prompt fails this verification and the next one asks again', async () => {
    const { attempts, dialogs } = await runElectron({ answers: ['cancel', 'trust'], attempts: 2 });

    assert.equal(attempts[0].ok, false);
    assert.equal(attempts[0].reason, 'certificate-declined');
    assert.deepEqual(attempts[1], { ok: true, cookie: 'access-session=granted' });
    assert.deepEqual(dialogs, ['证书安全警告', '证书安全警告']);
});

test('a certificate trusted once without remembering passes the next verification without asking again', async () => {
    const { attempts, dialogs } = await runElectron({ answers: ['trust'], attempts: 2 });

    assert.deepEqual(attempts, [{ ok: true, cookie: 'access-session=granted' }, { ok: true, cookie: 'access-session=granted' }]);
    assert.deepEqual(dialogs, ['证书安全警告']);
});

test('a remembered certificate passes access code verification without asking', async () => {
    const { attempts, dialogs } = await runElectron({ remembered: true, answers: [], attempts: 1 });

    assert.deepEqual(attempts, [{ ok: true, cookie: 'access-session=granted' }]);
    assert.deepEqual(dialogs, []);
});
