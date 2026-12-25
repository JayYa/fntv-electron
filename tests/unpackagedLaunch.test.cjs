const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { workflow } = require('./helpers/workflowSteps.cjs');

const root = path.resolve(__dirname, '..');

function steps() {
    const job = workflow('ci.yml').jobs.test;
    const find = name => job.steps.find(step => step.name === name);
    return {
        job,
        index: step => job.steps.indexOf(step),
        startFonts: find('Start installing Linux display and CJK fonts'),
        compile: find('Compile TypeScript'),
        finishFonts: find('Finish installing Linux display and CJK fonts'),
        launch: find('Run checks and launch unpackaged app'),
        upload: find('Upload unpackaged launch artifacts'),
    };
}

test('every ci.yml cell compiles once then runs checks and unpackaged launch in parallel, with background xvfb on Linux', () => {
    const { job, index, startFonts, compile, finishFonts, launch } = steps();
    assert.deepEqual(job.strategy.matrix.os, ['ubuntu-latest', 'windows-latest', 'macos-latest']);
    assert.ok(index(startFonts) < index(compile) && index(compile) < index(finishFonts) && index(finishFonts) < index(launch));
    assert.equal(launch.if, undefined);
    assert.equal(launch['timeout-minutes'], 8);
    assert.match(launch.run, /xvfb-run -a .*node scripts\/smoke-unpackaged\.cjs/);
    assert.match(launch.run, /else\n\s+node scripts\/smoke-unpackaged\.cjs/);
    assert.equal(startFonts.if, "runner.os == 'Linux'");
    assert.equal(finishFonts.if, "runner.os == 'Linux'");
    assert.match(startFonts.run, /xvfb/);
    assert.match(startFonts.run, /fonts-noto-cjk/);
});

test('a failed launch uploads the screenshot and logs the smoke test wrote', () => {
    const { index, launch, upload } = steps();
    assert.ok(index(launch) < index(upload));
    assert.equal(upload.if, 'failure()');
    assert.match(upload.uses, /^actions\/upload-artifact@[0-9a-f]{40}$/);
    assert.equal(upload.with.name, 'unpackaged-${{ runner.os }}');
    assert.equal(upload.with.path, launch.env.FNTV_SMOKE_ARTIFACTS);
});

test('pnpm run test:smoke:unpackaged compiles before launching', () => {
    const { scripts } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.equal(scripts['test:smoke:unpackaged'], 'pnpm run compile && node scripts/smoke-unpackaged.cjs');
});
