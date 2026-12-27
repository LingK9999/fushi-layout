// 两份公开静态弹窗的双端断点诊断。只读各端自身的文本和断行结果，不按坐标聚类。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { accessSync, constants, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { extname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEntryPoint, matrixCliDefaults, matrixVariant } from '../../reference/common.mjs';
import { Cdp, evaluateString, EXTRACT_JS, extractCase, launch } from '../../reference/extract.mjs';
import { buildMatrixInjectScript, LAYER_ORDER_ATTR } from '../../reference/matrix_inject.mjs';
import { resolveExecutable } from '../../reference/proc.mjs';

// 原生行首可能是等价光标位置，如注音前的基字尾。让 Chromium 从该位置选取一个字素，
// 严格核对两端及文本。不会把该偏移直接当作字素，也不靠偏移加减猜测下一节点。
const collect = '(' + function collect(root, attr) {
  const selection = getSelection();
  const records = [];
  const paths = new Map();
  const point = (n, offset) => n?.nodeType === Node.TEXT_NODE && paths.has(n.parentElement)
    ? [paths.get(n.parentElement), [...n.parentElement.childNodes].indexOf(n), offset] : null;
  let unsupported = false;
  // 行尾可能位于尚未采样的后代或兄弟节点，先为整棵树建立索引。
  function indexTree(el, box) {
    paths.set(el, box.path);
    let child = 0;
    for (const c of el.children) if (!c.hasAttribute(attr)) indexTree(c, box.children[child++]);
    if (child !== (box.children?.length ?? 0)) throw Error('源子树与转储不符');
  }
  indexTree(document.documentElement, root);
  function visit(el, box) {
    if (el.localName !== box.tag) throw Error('源元素与转储不符');
    const css = getComputedStyle(el);
    if (css.columnCount !== 'auto' || css.columnWidth !== 'auto' || css.writingMode !== 'horizontal-tb' ||
        css.direction !== 'ltr' || css.order !== '0') unsupported = true;
    let child = 0;
    el.childNodes.forEach((node, index) => {
      if (node.nodeType === Node.ELEMENT_NODE && !node.hasAttribute(attr)) visit(node, box.children[child++]);
      const run = box.texts?.find(t => t.node_index === index);
      for (const c of run?.clusters ?? []) {
        if (!c.rects.some(r => r.width > 0 && r.height > 0)) continue;
        selection.collapse(node, c.offset + c.text.length);
        selection.modify('move', 'backward', 'lineboundary');
        selection.modify('extend', 'forward', 'character');
        const start = point(selection.anchorNode, selection.anchorOffset);
        const end = point(selection.focusNode, selection.focusOffset), selected = selection.toString();
        selection.collapse(node, c.offset);
        selection.modify('move', 'forward', 'lineboundary');
        records.push({ at: point(node, c.offset), text: c.text, start, end, selected,
          finish: point(selection.focusNode, selection.focusOffset) });
      }
    });
  }
  // 行首可能在同一行更早的节点，按 DOM 逻辑顺序遍历。
  try {
    visit(document.documentElement, root);
  } finally {
    selection.removeAllRanges();
  }
  return JSON.stringify({ unsupported, records });
}.toString() + ')(JSON.parse(' + EXTRACT_JS + '),' + JSON.stringify(LAYER_ORDER_ATTR) + ')';

const key = point => JSON.stringify(point);

// 单栏仅在两端各自确认没有分栏和重排后才成立。保留不完备的诊断，不补造断点。
function summarize(all, rows, issues, dump) {
  const visible = new Set();
  function scan(box) {
    for (const t of box.texts ?? []) for (const c of t.clusters) {
      if (c.rects.some(r => r.width > 0 && r.height > 0)) visible.add(key([box.path, t.node_index, c.offset]));
    }
    for (const child of box.children ?? []) scan(child);
  }
  scan(dump.root);
  const order = new Map(all.map((p, i) => [key(p), i]));
  rows.sort((a, b) => order.get(key(a[0])) - order.get(key(b[0])));
  const members = rows.flat().map(key);
  if (!all.length || visible.size !== all.length || members.some(p => !visible.has(p)) ||
      members.length !== all.length || new Set(members).size !== all.length ||
      order.size !== all.length || members.some(p => !order.has(p))) issues.add('字素有遗漏或重复');
  if (!issues.size && members.some((p, i) => order.get(p) !== i)) issues.add('源字素顺序与行顺序不符');
  const starts = rows.map(row => row[0]);
  const result = { visible: all.length, starts, issues: [...issues] };
  if (!issues.size) result.breaks = { lines: starts, columns: [all[0]] };
  return result;
}

export function browserRows({ unsupported, records }, dump) {
  const issues = new Set();
  if (unsupported) issues.add('分栏或非默认阅读顺序');
  const groups = new Map(), ends = new Map();
  const glyphs = new Map(records.map(r => [key(r.at), r]));
  let previous;
  for (const r of records) {
    const id = key(r.start), first = glyphs.get(id);
    if (!r.start || !r.finish || !first || first.text !== r.selected ||
        key(r.end) !== key([r.start[0], r.start[1], r.start[2] + first.text.length])) {
      issues.add('无法唯一确定行首字素');
    }
    if (!groups.has(id)) {
      if (id !== key(r.at)) issues.add('行首与首个可见字素不符');
      groups.set(id, []);
    } else if (previous !== id) issues.add('嵌套行的归属待确认');
    if (ends.has(id) && ends.get(id) !== key(r.finish)) issues.add('同一行起点对应多个终点');
    ends.set(id, key(r.finish));
    groups.get(id).push(r.at);
    previous = id;
  }
  if (new Set(ends.values()).size !== ends.size) issues.add('多行共用同一终点');
  return summarize(records.map(r => r.at), [...groups.values()], issues, dump);
}

export function nativeRows({ trace, dump }) {
  const issues = new Set(), rows = [], nodes = new Map(), all = [];
  for (const [id, path, index] of trace.nodes) {
    const box = (path ? path.split('/') : []).reduce((b, k) => b?.children?.[k], dump.root);
    const run = box?.texts?.find(t => t.node_index === index);
    if (!run) {
      issues.add('源文本节点无法定位');
      continue;
    }
    nodes.set(id, run.clusters.map(c => {
      if (!c.rects.some(r => r.width > 0 && r.height > 0)) return null;
      const point = [path, index, c.offset];
      all.push(point);
      return point;
    }));
  }
  function visit(items, row) {
    for (const item of items) {
      if (item.text) {
        const [node, cluster] = item.text;
        if (node >= trace.sources) continue; // 伪元素生成内容没有源文本锚点。
        const point = nodes.get(node)?.[cluster];
        if (point === undefined) issues.add('源字素无法定位');
        if (point) row.push(point);
      } else if (item.ruby) {
        issues.add('注音轨道的行归属待确认');
        visit(item.ruby.base, row);
        for (const part of [item.ruby.rt, item.ruby.rtc]) readLine(part);
      } else if (item.atomic !== undefined) {
        issues.add('原子行内盒与外层行可能共用首字素');
      } else if (item !== 'marker') issues.add('未知行内项');
    }
  }
  function readLine(items) {
    const row = [];
    visit(items, row);
    if (row.length) rows.push(row);
  }
  for (const [, , items] of trace.lines) readLine(items);
  return summarize(all, rows, issues, dump);
}

/** @param {string} path */
function directExecutable(path) {
  const file = realpathSync(path);
  if (process.platform === 'win32' && extname(file).toLowerCase() !== '.exe') {
    throw new Error('Windows 工具必须是可直接启动的 .exe 文件');
  }
  accessSync(file, constants.X_OK);
  // 保留调用名称，Cargo 等工具的代理入口按启动文件名选择命令。
  return path;
}

/** @param {string | undefined} configured 由运行者通过 CHROME 配置的本机程序 */
export function popupChromePath(configured = process.env.CHROME) {
  if (!configured || !isAbsolute(configured)) throw new Error('请将 CHROME 设为 Chromium 可执行文件的绝对路径');
  return directExecutable(resolveExecutable(configured));
}

/** @param {NodeJS.ProcessEnv} env */
export function popupCargoPath(env = process.env) {
  // 仅使用显式工具链覆盖或 Cargo 安装目录，禁止从启动目录与 PATH 寻找程序。
  return directExecutable(resolveExecutable('cargo', { ...env, PATH: '', PATHEXT: '.EXE' }));
}

async function main() {
  const chrome = popupChromePath();
  const cargo = popupCargoPath();
  const repo = fileURLToPath(new URL('../../../', import.meta.url));
  const log = execFileSync(cargo, ['test', '--locked', '--offline', '-j', '2', '-p', 'fl_engine', '--lib',
    'layout::popup_probe::public_popups', '--', '--exact', '--ignored', '--nocapture'],
    { cwd: repo, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  const runs = log.split(/\r?\n/).filter(line => line.startsWith('FL_POPUP ')).map(line => JSON.parse(line.slice(9)));
  assert.deepEqual(runs.map(r => r.dump.meta.case_id),
    ['dict/mdx/grid-table-popup.html', 'dict/yomitan/structured-content.html']);
  const target = join(repo, 'target');
  mkdirSync(target, { recursive: true });
  const out = mkdtempSync(join(target, 'popup-breaks-'));
  const opt = { ...matrixCliDefaults(out), viewport: '360x640', dpr: 2 };
  const matrix = matrixVariant(opt);
  const { proc, transport, profile } = await launch(chrome, 60000);
  try {
    const cdp = await Cdp.connect(transport, 60000);
    const { product } = await cdp.send('Browser.getVersion');
    for (const [i, run] of runs.entries()) {
      const { case_id, variant } = run.dump.meta;
      assert.equal(variant, matrix.variant);
      const actual = nativeRows(run);
      let observed;
      await extractCase(cdp, join(repo, 'conformance/corpus', case_id), case_id, {
        ...matrix, engine: 'chromium/' + product.split('/')[1], injectScript: buildMatrixInjectScript(opt),
        out, dpr: opt.dpr,
        async inspectSnapshot(sid, contextId) {
          assert.equal(observed, undefined);
          const evaluate = expression => evaluateString(cdp, sid, expression, { contextId });
          const before = await evaluate(EXTRACT_JS);
          observed = JSON.parse(await evaluate(collect));
          assert.equal(await evaluate(EXTRACT_JS), before);
        },
      });
      const file = join(out, case_id.slice(0, -5), variant + '.json');
      const ref = JSON.parse(readFileSync(file, 'utf8'));
      assert.equal(ref.meta.case_id, case_id);
      assert.equal(ref.meta.variant, variant);
      const reference = browserRows(observed, ref);
      const save = (name, data) => writeFileSync(join(out, i + '.' + name + '.json'), JSON.stringify(data) + '\n');
      save('actual', run.dump);
      save('diagnostic', { case_id, variant, reference, actual, observed, trace: run.trace });
      if (reference.breaks && actual.breaks) {
        // 各自完备时即使两端不一致也原样交给 report.mjs 判定。
        save('breaks', { case_id, variant, reference: reference.breaks, actual: actual.breaks });
        console.log(case_id, '已取得独立断点，需结合原清单复核');
      } else console.log(case_id, '未验证', [...reference.issues, ...actual.issues].join('、'));
    }
    cdp.ws.close();
  } finally {
    proc.kill();
    if (proc.exitCode === null) await new Promise(done => proc.once('exit', done));
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
  console.log(out);
}

if (isEntryPoint(import.meta.url)) {
  if (process.argv.length > 2) throw new Error('请通过 CHROME 配置 Chromium；本命令不接收位置参数');
  await main();
}
