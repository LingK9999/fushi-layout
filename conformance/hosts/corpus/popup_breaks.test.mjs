import assert from 'node:assert/strict';
import test from 'node:test';
import { browserRows, nativeRows } from './popup_breaks.mjs';

const point = offset => ['', 0, offset];
const run = { node_index: 0, clusters: [0, 2, 3].map(offset => ({
  offset, rects: [{ width: offset === 2 ? 0 : 10, height: 10 }],
})) };
const dump = { root: { path: '', texts: [run] } };
const glyph = i => ({ text: [1, i] });
const native = rows => nativeRows({ dump, trace: { sources: 2, nodes: [[1, '', 0]],
  lines: rows.map((row, i) => [0, i, row]) } });
const select = (text, offset) => ({ at: point(offset), text, selected: text,
  start: point(offset), end: point(offset + text.length), finish: point(offset + text.length) });

test('独立观测有两个可见行首，跳过零宽折叠空格并保留 UTF-16 偏移', () => {
  const expected = { lines: [point(0), point(3)], columns: [point(0)] };
  const records = [select('𠮷', 0), select('中', 3)];
  assert.deepEqual(browserRows({ records }, dump).breaks, expected);
  assert.deepEqual(native([[glyph(0), glyph(1)], [glyph(2)]]).breaks, expected);
  assert.equal(browserRows({ records, unsupported: true }, dump).breaks, undefined);
});

test('漏采、重复及无源锚点不出具证据', () => {
  assert.equal(native([[glyph(0)]]).breaks, undefined);
  assert.equal(native([[glyph(0), glyph(2)], [glyph(2)]]).breaks, undefined);
  assert.equal(native([[glyph(0), glyph(2), glyph(3)]]).breaks, undefined);
  assert.equal(browserRows({ records: [select('𠮷', 0)] }, dump).breaks, undefined);
});

test('仅选到半个字素或两个起点共享行尾时保持未验证', () => {
  for (const field of [{ end: point(1) }, { finish: point(4) }, { start: null }]) {
    const records = [{ ...select('𠮷', 0), ...field }, select('中', 3)];
    assert.equal(browserRows({ records }, dump).breaks, undefined);
  }
});

test('注音轨道可单独定位，归属未定时不并入基文冒充完整行', () => {
  const ruby = native([[{ ruby: { base: [glyph(0)], rt: [glyph(2)], rtc: [] } }]]);
  assert.deepEqual(ruby.starts, [point(0), point(3)]);
  assert.equal(ruby.breaks, undefined);
  assert.equal(native([[{ atomic: 1 }, glyph(0), glyph(2)]]).breaks, undefined);
});

test('嵌套行回到外层时，保留注音锚点及歧义，不把外层拆成两行', () => {
  const third = { ...run, clusters: [...run.clusters, { offset: 4, rects: [{ width: 5, height: 10 }] }] };
  const records = [select('𠮷', 0), select('と', 3), { ...select('𠮷', 0), at: point(4), text: '。' }];
  const result = browserRows({ records }, { root: { path: '', texts: [third] } });
  assert.deepEqual(result.starts, [point(0), point(3)]);
  assert.ok(result.issues.includes('嵌套行的归属待确认'));
  assert.equal(result.breaks, undefined);
});

test('源节点缺测和单行内的乱序不能仅靠总数通过', () => {
  const hidden = { ...run, node_index: 1 };
  const partial = nativeRows({ dump: { root: { path: '', texts: [run, hidden] } },
    trace: { sources: 2, nodes: [[1, '', 0]], lines: [[0, 0, [glyph(0), glyph(2)]]] } });
  assert.equal(partial.breaks, undefined);
  assert.equal(native([[glyph(2), glyph(0)]]).breaks, undefined);
});
