import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { baselineResult } from './preverify_baseline.mjs';

const script = fileURLToPath(new URL('../crates/fl_engine/scripts/determinism_dump.mjs', import.meta.url));
const manifest = JSON.stringify({ 'case.json': 'a'.repeat(64) });

/** @param {import('node:test').TestContext} t @param {string} base */
function compare(t, base) {
  const dir = mkdtempSync(join(tmpdir(), 'preverify-baseline-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const differing = join(dir, 'differing.txt');
  writeFileSync(join(dir, 'base.json'), base);
  writeFileSync(join(dir, 'local.json'), manifest);
  const result = spawnSync(process.execPath, [script, 'compare-manifests', 'base.json', 'local.json'], {
    cwd: dir, env: { ...process.env, FL_DIFFERING: differing }, encoding: 'utf8', windowsHide: true,
  });
  if (result.error) throw result.error;
  assert.ok(result.status !== null, result.stderr);
  return { code: result.status, differing };
}

test('基线与本地摘要一致时，两种模式均通过', (t) => {
  const { code, differing } = compare(t, manifest);
  assert.equal(code, 0);
  for (const strict of [false, true]) {
    const notes = [];
    assert.equal(baselineResult(code, strict, 'main', differing, notes).code, 0);
    assert.deepEqual(notes, []);
  }
});

test('实际摘要差异默认提示，严格模式失败，两者均指向差异清单', (t) => {
  const { code, differing } = compare(t, JSON.stringify({ 'case.json': 'b'.repeat(64) }));
  assert.equal(code, 1);
  assert.equal(readFileSync(differing, 'utf8'), 'case.json\n');
  const notes = [];
  assert.equal(baselineResult(code, false, 'main', differing, notes).code, 0);
  assert.equal(notes.length, 1);
  assert.ok(notes[0].includes(differing));
  const strict = baselineResult(code, true, 'main', differing, notes);
  assert.equal(strict.code, 1);
  assert.ok(strict.note.includes(differing));
  assert.equal(notes.length, 1);
});

test('损坏的基线 JSON 和其他工具错误始终失败，不报告输出差异', (t) => {
  const { code, differing } = compare(t, '{');
  assert.equal(code, 2);
  for (const error of [code, 7]) {
    for (const strict of [false, true]) {
      const notes = [];
      const result = baselineResult(error, strict, 'main', differing, notes);
      assert.equal(result.code, error);
      assert.match(result.note, /比对摘要失败/);
      assert.ok(!result.note.includes(differing));
      assert.deepEqual(notes, []);
    }
  }
});
