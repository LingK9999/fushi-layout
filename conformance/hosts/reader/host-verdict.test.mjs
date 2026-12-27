// 检查 summary 和 verify 都会拒绝不一致的落盘成功判定。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { expandProfiles } from './profiles.mjs';

test('汇总和验收校验落盘成功判定，保留有效的简化旧记录', (t) => {
  const out = mkdtempSync(join(tmpdir(), 'fl-reader-verdict-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const run = 'run-Ab123C';
  const profiles = expandProfiles([]).filter((profile) => profile.group === 'primary');
  const served = Object.fromEntries(profiles.map(({ id }) => [id, { writingMode: 'horizontal-tb' }]));
  const books = [{ id: 'b01', chapters: [{ index: 0, served }] }];
  const manifest = { run, profiles, books };
  const version = 'legacy-render-version';
  const strict = { pass: true, mismatches: 0, mechanisms: [], kinds: {} };
  const render = { ok: true, reference: 'ok' };
  /** @param {string} path @param {unknown} value @returns {void} */
  function write(path, value) {
    writeFileSync(path, JSON.stringify(value));
  }
  write(join(out, 'manifest.json'), manifest);
  write(join(out, 'job.json'), { out: join(out, run, 'host') });

  /** @param {string} profile @param {Record<string, unknown>} info @param {Record<string, unknown>} base @returns {void} */
  function record(profile, info, base) {
    const caseId = 'b01/ch0000/' + profile;
    const dir = join(out, run, 'cases', 'b01', 'ch0000', profile);
    mkdirSync(dir, { recursive: true });
    write(join(dir, 'render.json'), { caseId, version, ...info });
    write(join(dir, 'baseline.json'), { caseId, version, ...base });
  }
  for (const { id } of profiles) record(id, render, { strict });
  const first = profiles[0].id;
  /** @param {string} command @param {number} code @param {RegExp} [message] @returns {void} */
  function check(command, code, message) {
    const result = spawnSync(process.execPath, [join(import.meta.dirname, 'host.mjs'), command, '--out', out], {
      encoding: 'utf8', windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.status, code, result.stderr);
    if (message) assert.match(result.stderr, message);
  }
  check('summary', 0);
  check('verify', 0);

  for (const info of [{ ...render, ok: 'false' }, { ...render, referenceProblems: ['font-load-error'] }]) {
    record(first, info, { strict });
    check('summary', 2, /参考渲染判定无效/);
    check('verify', 2, /参考渲染判定无效/);
  }
  for (const result of [{ ...strict, pass: 'false' }, { ...strict, mismatches: 1 }]) {
    record(first, render, { strict: result });
    check('summary', 2, /严格比对判定无效/);
    check('verify', 2, /严格比对判定无效/);
  }

  record(first, render, { strict: { pass: false, primary: 'engine-error:panic' } });
  check('summary', 0);
  check('verify', 1);
  record(first, { ok: false, errorKind: 'timeout' }, { skipped: 'render-failed' });
  check('summary', 0);
  check('verify', 1);
});
