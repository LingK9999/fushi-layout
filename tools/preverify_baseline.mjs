/**
 * 解读 determinism_dump.mjs compare-manifests 的退出码。只有 1 表示成功比对后发现差异。
 * @param {number} code @param {boolean} strictBaseline @param {string} where
 * @param {string} differing @param {string[]} notes
 * @returns {{ code: number, note: string }}
 */
export function baselineResult(code, strictBaseline, where, differing, notes) {
  if (code === 0) return { code: 0, note: `与 ${where} 逐文件一致` };
  if (code !== 1) return { code, note: `与 ${where} 比对摘要失败（工具退出码 ${code}）` };
  const msg = `与 ${where} 有输出不同（清单 ${differing}）`;
  if (strictBaseline) return { code: 1, note: msg };
  notes.push(`确定性：本改动改变了引擎输出——${msg}。若是有意为之可以忽略；--strict-baseline 会把它判红。`);
  return { code: 0, note: '有差异（提示，见汇总）' };
}
