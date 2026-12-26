import {test} from 'node:test';
import assert from 'node:assert/strict';
import {verifyRun} from './verify_typography_run.mjs';

const l2 = {level:'L2',group:'smoke',id:'b',variant:'v',pass:false,failedPixels:7};
const l3 = {level:'L3',group:'wpt',id:'a',variant:'v',pass:true,failedPixels:0};
const diagnostic = {level:'L2',group:'smoke',case_id:'b',variant:'v',failed_pixels:7};
const r = {ok:false, fatal_errors:[], missing:[], blocking_total:1, blocking_passed:0,
  regressions:[diagnostic],unpassed_entries:[]};
const c = {complete:true, failures:[], scope:{matrix:'core',glyphMetrics:'exact',variants:['v']},
  results:[l2,l3]};
const base = {cells:{x:{total:1,pass:1}}};
const check = (status=1, report=r, run=c, actual={cells:{x:{total:1,pass:0}}}) =>
  verifyRun(status, report, run, base, actual, [{id:'a'}]);

test('出版验收区分 Chrome 诊断、自绘回归、漏跑和工具错误', () => {
  assert.equal(check(), 1);
  assert.throws(() => check(2));
  assert.throws(() => check(1,{...r,regressions:[{level:'L3'}]}), /关键自绘回归/);
  assert.throws(() => check(1,{...r,missing:['a']}));
  assert.throws(() => check(1,r,{...c,results:[l2]}), /漏跑自绘用例/);
  assert.throws(() => check(1,r,{...c,failures:['a']}));
  assert.throws(() => check(1,r,c,{cells:{}}));
});

test('历史 L2 差异必须对应本次同组、同用例、同组合的失败像素数', () => {
  for (const changed of [{group:'dict'}, {id:'c'}, {variant:'w'}, {failedPixels:8},
    {pass:true,failedPixels:0}]) {
    const results = [{...l2,...changed},l3];
    assert.throws(() => check(1,r,{...c,results}), /L2 差异与本次检查不一致/);
  }
  assert.throws(() => check(1,r,{...c,results:[l2,l2,l3]}), /重复的关键检查/);
  const twice = {...r,blocking_total:2,regressions:[diagnostic,diagnostic]};
  assert.throws(() => check(1,twice), /L2 差异与本次检查不一致/);
});

test('单列追踪项按同一用例累计，允许部分组合和清单外差异，禁止复用相同结果', () => {
  const entry = {level:'L2',group:'smoke',case_id:'b',total_variants:1,
    passed_variants:0,failed_variants:1,missing_variants:0};
  const run = {...c,scope:{...c.scope,variants:['v','w','x']},
    results:[l2,l3,{...l2,variant:'w'},{...l3,variant:'w'},
      {...l2,variant:'x',pass:true,failedPixels:0},{...l3,variant:'x'}]};
  const report = {...r,unpassed_entries:[entry]};
  assert.equal(check(1,report,run), 1);
  const mismatch = /单列追踪项与本次检查不一致/;
  assert.throws(() => check(1,report), mismatch);
  assert.throws(() => check(1,{...r,unpassed_entries:[entry,entry]},run), mismatch);
  const passed = {...entry,passed_variants:1,failed_variants:0};
  assert.equal(check(1,{...r,unpassed_entries:[entry,passed]},run), 1);
});

test('拒绝把旧的通过报告配给同时缩减范围与结果的检查', () => {
  const entry = {level:'L3',group:'wpt',case_id:'a',total_variants:2,
    passed_variants:2,failed_variants:0,missing_variants:0};
  const report = {...r,ok:true,blocking_passed:1,regressions:[],unpassed_entries:[entry]};
  const run = {...c,results:[{...l2,pass:true,failedPixels:0},l3]};
  assert.throws(() => check(0,report,run), /单列追踪项与本次检查不一致/);
  assert.equal(check(0,report,{...run,scope:{...run.scope,variants:['v','w']},
    results:[...run.results,{...l3,variant:'w'}]}), 0);
});
