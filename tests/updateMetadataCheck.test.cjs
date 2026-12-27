const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const yaml = require('js-yaml');

const { main } = require('../scripts/check-update-metadata.cjs');

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'check-update-metadata.cjs');
const INSTALLER = 'FNMedia_9.9.9_win_x64.exe';
const CONTENT = Buffer.from('fake installer');

const sha512Of = buffer => crypto.createHash('sha512').update(buffer).digest('base64');

function metadataFor(name, content, overrides = {}) {
    const entry = { url: name, sha512: sha512Of(content), size: content.length, ...overrides.entry };
    return {
        version: '9.9.9',
        files: [entry],
        path: overrides.path ?? name,
        sha512: overrides.sha512 ?? entry.sha512,
        releaseDate: '2026-11-14T00:00:00.000Z',
    };
}

function releaseDir(t, files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fntv-update-metadata-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    for (const [name, content] of Object.entries(files)) {
        fs.writeFileSync(path.join(dir, name), typeof content === 'string' || Buffer.isBuffer(content) ? content : yaml.dump(content));
    }
    return dir;
}

async function check(dir, ...names) {
    const lines = [];
    const status = await main([dir, ...names], line => lines.push(line));
    return { status, stdout: `${lines.join('\n')}\n`, stderr: '' };
}

const errorsOf = result => result.stdout.split(/\r?\n/).filter(line => line.startsWith('::error::'));

test('metadata that matches the installers passes via CLI and prints one summary line per metadata file', t => {
    const linuxInstaller = 'FNMedia_9.9.9_linux_x86_64.AppImage';
    const dir = releaseDir(t, {
        [INSTALLER]: CONTENT,
        [linuxInstaller]: 'another installer',
        'latest.yml': metadataFor(INSTALLER, CONTENT),
        'latest-linux.yml': metadataFor(linuxInstaller, Buffer.from('another installer')),
    });
    const result = spawnSync(process.execPath, [SCRIPT, dir, 'latest.yml', 'latest-linux.yml'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(errorsOf(result), []);
    const lines = result.stdout.trim().split(/\r?\n/);
    assert.equal(lines.length, 2, result.stdout);
    assert.match(lines[0], new RegExp(`^latest\\.yml: .*${INSTALLER.replace(/\./g, '\\.')}`));
    assert.match(lines[1], /^latest-linux\.yml: /);
});

test('a missing installer fails the check', async t => {
    const dir = releaseDir(t, { 'latest.yml': metadataFor(INSTALLER, CONTENT) });
    const result = await check(dir, 'latest.yml');
    assert.notEqual(result.status, 0);
    const errors = errorsOf(result);
    assert.ok(errors.length > 0, result.stdout);
    for (const error of errors) {
        assert.match(error, /latest\.yml/);
        assert.ok(error.includes(INSTALLER), error);
        assert.match(error, /missing/);
    }
});

test('a size that differs from the installer fails the check with the expected and actual size', async t => {
    const dir = releaseDir(t, { [INSTALLER]: CONTENT, 'latest.yml': metadataFor(INSTALLER, CONTENT, { entry: { size: 999 } }) });
    const result = await check(dir, 'latest.yml');
    assert.notEqual(result.status, 0);
    assert.deepEqual(errorsOf(result), [`::error::latest.yml: files[0].size expected 999, actual ${CONTENT.length}`]);
});

test('a sha512 that differs from the installer fails the check with the expected and actual hash', async t => {
    const wrong = sha512Of(Buffer.from('other bytes'));
    const dir = releaseDir(t, { [INSTALLER]: CONTENT, 'latest.yml': metadataFor(INSTALLER, CONTENT, { entry: { sha512: wrong }, sha512: wrong }) });
    const result = await check(dir, 'latest.yml');
    assert.notEqual(result.status, 0);
    assert.deepEqual(errorsOf(result), [`::error::latest.yml: files[0].sha512 expected ${wrong}, actual ${sha512Of(CONTENT)}`]);
});

test('a top-level path that differs from files[0].url fails the check', async t => {
    const other = 'FNMedia_9.9.8_win_x64.exe';
    const dir = releaseDir(t, { [INSTALLER]: CONTENT, [other]: CONTENT, 'latest.yml': metadataFor(INSTALLER, CONTENT, { path: other }) });
    const result = await check(dir, 'latest.yml');
    assert.notEqual(result.status, 0);
    assert.deepEqual(errorsOf(result), [`::error::latest.yml: path expected ${INSTALLER} (files[0].url), actual ${other}`]);
});

test('a top-level sha512 that differs from files[0].sha512 fails the check', async t => {
    const wrong = sha512Of(Buffer.from('other bytes'));
    const dir = releaseDir(t, { [INSTALLER]: CONTENT, 'latest.yml': metadataFor(INSTALLER, CONTENT, { sha512: wrong }) });
    const result = await check(dir, 'latest.yml');
    assert.notEqual(result.status, 0);
    assert.deepEqual(errorsOf(result), [`::error::latest.yml: sha512 expected ${sha512Of(CONTENT)} (files[0].sha512), actual ${wrong}`]);
});

test('a missing metadata file fails the check and every requested file is still checked', async t => {
    const dir = releaseDir(t, { [INSTALLER]: CONTENT, 'latest.yml': metadataFor(INSTALLER, CONTENT) });
    const result = await check(dir, 'latest-linux.yml', 'latest.yml');
    assert.notEqual(result.status, 0);
    assert.deepEqual(errorsOf(result), ['::error::latest-linux.yml: file expected in the output directory, actual missing']);
    assert.match(result.stdout, /^latest\.yml: /m);
});

test('metadata without any files entry fails the check', async t => {
    const metadata = metadataFor(INSTALLER, CONTENT);
    metadata.files = [];
    const dir = releaseDir(t, { [INSTALLER]: CONTENT, 'latest.yml': metadata });
    const result = await check(dir, 'latest.yml');
    assert.notEqual(result.status, 0);
    assert.deepEqual(errorsOf(result), ['::error::latest.yml: files expected at least one entry, actual 0']);
});

test('a top-level path that points to a missing installer reports both the mismatch and the missing file', async t => {
    const dir = releaseDir(t, { [INSTALLER]: CONTENT, 'latest.yml': metadataFor(INSTALLER, CONTENT, { path: 'gone.exe' }) });
    const result = await check(dir, 'latest.yml');
    assert.notEqual(result.status, 0);
    assert.deepEqual(errorsOf(result), [
        `::error::latest.yml: path expected ${INSTALLER} (files[0].url), actual gone.exe`,
        '::error::latest.yml: path expected gone.exe in the output directory, actual missing',
    ]);
});

test('metadata that is not valid YAML fails the check with an annotation instead of a stack trace', async t => {
    const dir = releaseDir(t, { 'latest.yml': 'files: [\n' });
    const result = await check(dir, 'latest.yml');
    assert.equal(result.status, 1);
    const errors = errorsOf(result);
    assert.equal(errors.length, 1, result.stdout + result.stderr);
    assert.match(errors[0], /^::error::latest\.yml: file expected valid YAML, actual /);
});

test('a files entry that is not a mapping fails the check with an annotation', async t => {
    const metadata = metadataFor(INSTALLER, CONTENT);
    metadata.files.push(null);
    const dir = releaseDir(t, { [INSTALLER]: CONTENT, 'latest.yml': metadata });
    const result = await check(dir, 'latest.yml');
    assert.equal(result.status, 1);
    assert.deepEqual(errorsOf(result), ['::error::latest.yml: files[1] expected a mapping with url, sha512 and size, actual null']);
});
