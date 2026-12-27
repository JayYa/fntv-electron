#!/usr/bin/env node
const fs = require('node:fs');

const TYPES = ['feat', 'fix', 'perf', 'docs', 'refactor', 'test', 'chore', 'ci', 'build', 'style', 'revert'];
const CONVENTIONAL = new RegExp(`^(${TYPES.join('|')})(\\([A-Za-z0-9._/-]+\\))?!?: \\S`);
const RELEASE_TYPES = ['feat', 'fix', 'perf'];
const INTERNAL_SCOPES = ['ci', 'build', 'test', 'tests'];
const RELEASE_WITH_INTERNAL_SCOPE = new RegExp(`^(${RELEASE_TYPES.join('|')})\\((${INTERNAL_SCOPES.join('|')})\\)!?:`, 'i');
const RELEASE_WITH_SCOPE = new RegExp(`^(${RELEASE_TYPES.join('|')})\\([^)]+\\)!?:`);
const GENERATED = /^(Merge |Revert "|(fixup|squash|amend)! )/;

function subjectOf(message) {
    return message
        .split(/\r?\n/)
        .map(line => line.trim())
        .find(line => line !== '' && !line.startsWith('#')) || '';
}

function isValid(subject) {
    return CONVENTIONAL.test(subject) || GENERATED.test(subject);
}

function validateMessage(message, where) {
    const errors = [];
    const subject = subjectOf(message);
    if (RELEASE_WITH_INTERNAL_SCOPE.test(subject)) {
        errors.push(`${where}把 CI、构建或测试方面的改动写成了会进 release 的类型：${JSON.stringify(subject)}`);
        errors.push([
            `${RELEASE_TYPES.join('、')} 不能搭配 scope ${INTERNAL_SCOPES.join('、')}：这些改动不进 release，`,
            '改用 ci:、build:、test: 或 chore: 类型（release-please-config.json 里是 hidden），例如 ci: 新增 Check 汇总 job。',
        ].join('\n'));
        return { status: 1, stderr: errors.join('\n') };
    }
    if (RELEASE_WITH_SCOPE.test(subject)) {
        errors.push(`${where}的 ${RELEASE_TYPES.join('、')} 带了 scope：${JSON.stringify(subject)}`);
        errors.push([
            'release-please 会把 scope 原样印成更新日志里的 **scope:** 前缀。',
            '去掉 scope，模块写进描述：feat: 播放：MPV 播放结束后刷新观看状态（docs/adr/0003-release-gate.md）。',
        ].join('\n'));
        return { status: 1, stderr: errors.join('\n') };
    }
    if (isValid(subject)) return { status: 0, stderr: '' };
    errors.push(`${where}不符合 Conventional Commits：${JSON.stringify(subject)}`);
    errors.push([
        '格式：type(scope): 描述；feat、fix、perf 不带 scope，其它类型 scope 可省略。',
        `type：${TYPES.join('、')}。`,
        'feat、fix、perf 的描述会进入用户可见的更新日志，写成用户能看懂的话（docs/adr/0003-release-gate.md）。',
    ].join('\n'));
    return { status: 1, stderr: errors.join('\n') };
}

function main(args) {
    if (args.length !== 1) {
        console.error('用法：check-commit-message.cjs <文件> | -');
        return 2;
    }

    const message = fs.readFileSync(args[0] === '-' ? 0 : args[0], 'utf8');
    const result = validateMessage(message, args[0] === '-' ? '标题' : '提交信息');
    if (result.stderr) console.error(result.stderr);
    return result.status;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { main, validateMessage };
