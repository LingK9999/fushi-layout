import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aggregate } from '../conformance/hosts/corpus/report.mjs';
import { table, update } from './scoreboard.mjs';

const report = aggregate({ category: 'popup', groups: [
  { minimum: 2, variants: ['v'], documents: [{ id: 'private', samples: { v: 1 } }] },
] }, () => ({ q0Text: true, q1Geometry: true, q1: null, q2: false }));

test('区分缺少证据、失败和样本不足，忽略不在白名单里的字段', () => {
  const out = table([{ ...report, title: 'private' }]);
  assert.ok(out.includes('1 组样本不足'));
  assert.ok(out.includes('1 份 Q1 未验证'));
  assert.ok(!out.includes('private'));
  assert.equal(out.match(/未验证 \|/g).length, 6);
});
test('拒绝重复类别、组和总计不符、数值注入', () => {
  assert.throws(() => table([report, report]));
  assert.throws(() => table([{ ...report, category: 'other' }]));
  assert.throws(() => table([{ ...report, errors: '|abc|' }]));
  assert.throws(() => table([{ ...report, groups: [...report.groups, ...report.groups] }]));
});
test('生成表格幂等且保留区块外的换行', () => {
  const text = 'a\r\n<!-- fl-corpus:start -->\r\n<!-- fl-corpus:end -->\r\nb';
  const next = update(text, [report]);
  assert.equal(update(next, [report]), next);
  assert.ok(next.startsWith('a\r\n') && next.endsWith('\r\nb'));
  assert.throws(() => update(text + text, [report]));
});

test('缺失、倒置或单侧重复的表格标记不得更新', () => {
  const start = '<!-- fl-corpus:start -->', end = '<!-- fl-corpus:end -->';
  for (const text of [' \n', start, end, end + start, start + start + end, start + end + end]) {
    assert.throws(() => update(text, [report]), /汇总数据或表格标记无效/);
  }
});

test('CLI 拒绝损坏的 UTF-8，更新合法 README 时保留 BOM 和区块外的字节', t => {
  const dir = mkdtempSync(join(tmpdir(), 'fl-scoreboard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'tools'));
  const cli = join(dir, 'tools', 'scoreboard.mjs');
  copyFileSync(new URL('./scoreboard.mjs', import.meta.url), cli);
  const input = join(dir, 'report.json'), path = join(dir, 'README.md');
  writeFileSync(input, JSON.stringify(report));
  const run = mode => spawnSync(process.execPath, [cli, mode, input], { encoding: 'utf8', windowsHide: true });
  const empty = '<!-- fl-corpus:start -->\r\n \t\r\n<!-- fl-corpus:end -->';
  for (const [mode, body] of [['--write', empty], ['--check', table([report])]]) {
    const invalid = Buffer.concat([Buffer.from(body), Buffer.from([0xff])]);
    writeFileSync(path, invalid);
    const result = run(mode);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.trim() && !result.stderr.includes(dir));
    assert.deepEqual(readFileSync(path), invalid);
  }
  const prefix = '\ufeff前言  \r\n', suffix = '\r\n后记\ufffd\t';
  writeFileSync(path, prefix + empty + suffix);
  assert.equal(run('--write').status, 0);
  assert.deepEqual(readFileSync(path), Buffer.from(prefix + table([report]).replaceAll('\n', '\r\n') + suffix));
  assert.equal(run('--check').status, 0);
});
