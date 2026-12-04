// ============================================================
// 2026-12-04 审计 C-33：管理台的产业名录与默认产业只有 adminIndustries 一份。
//  · 名录跟着 dataModel/scope 的 INDUSTRY_LABELS 走（新增产业只改 scope 一处）；
//  · 默认产业 = 手机（Eason 11-03 定：管理台全部界面锁定单产业、默认手机）；
//  · 锁测：管理台正式源码里不得再手写一份产业中文名数组（此前抄了 6 遍）。
// 本包没有 @types/node：源码原文经变量说明符动态取 node:fs 读取（与 scrollbarTokens.test.ts 同法）。
// ============================================================
import { beforeAll, describe, expect, it } from 'vitest';
import { INDUSTRY_LABELS } from '../../../dataModel/scope';
import { ADMIN_INDUSTRIES, ADMIN_INDUSTRY_ENTRIES, DEFAULT_ADMIN_INDUSTRY, DEFAULT_ADMIN_INDUSTRY_CODE } from '../adminIndustries';

interface DirentLike {
  name: string;
  isDirectory(): boolean;
}
interface FsLike {
  readFileSync(path: string, encoding: 'utf8'): string;
  readdirSync(path: string, options: { withFileTypes: true }): DirentLike[];
}
const fsOf = async (): Promise<FsLike> => (await import(/* @vite-ignore */ 'node:fs' as string)) as FsLike;
const urlOf = async (): Promise<{ fileURLToPath(u: URL): string }> =>
  (await import(/* @vite-ignore */ 'node:url' as string)) as { fileURLToPath(u: URL): string };

let sources: [string, string][] = [];
beforeAll(async () => {
  const fs = await fsOf();
  const { fileURLToPath } = await urlOf();
  const dir = fileURLToPath(new URL('../', import.meta.url));
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() || !/\.(tsx|ts)$/.test(entry.name) || /\.test\./.test(entry.name)) continue;
    const full = `${dir}${entry.name}`;
    sources.push([entry.name, fs.readFileSync(full, 'utf8')]);
  }
});

describe('C-33 · 管理台产业名录单一来源', () => {
  it('名录 = INDUSTRY_LABELS 的书写顺序；默认产业手机在名录里', () => {
    expect([...ADMIN_INDUSTRIES]).toEqual(Object.values(INDUSTRY_LABELS));
    expect(ADMIN_INDUSTRIES[0]).toBe('手机');
    expect(DEFAULT_ADMIN_INDUSTRY).toBe('手机');
    expect(ADMIN_INDUSTRIES).toContain(DEFAULT_ADMIN_INDUSTRY);
    expect(DEFAULT_ADMIN_INDUSTRY_CODE).toBe('phone');
  });

  it('带产业代码的名录与中文名逐项对应', () => {
    expect(ADMIN_INDUSTRY_ENTRIES.map(([code]) => code).sort()).toEqual(Object.keys(INDUSTRY_LABELS).sort());
    for (const [code, label] of ADMIN_INDUSTRY_ENTRIES) expect(INDUSTRY_LABELS[code]).toBe(label);
  });

  it('管理台正式源码里不再手写产业中文名数组（要改名录去 adminIndustries / scope）', () => {
    expect(sources.length).toBeGreaterThan(5);
    // 两个及以上产业中文名排在一个方括号里 = 又抄了一份名录
    const handCopied = /\[[^\]\n]*'(手机|平板|穿戴|音频|IoT|PC)'[^\]\n]*'(手机|平板|穿戴|音频|IoT|PC)'/;
    const offenders = sources.filter(([name, text]) => name !== 'adminIndustries.ts' && handCopied.test(text)).map(([name]) => name);
    expect(offenders).toEqual([]);
  });

  it('默认产业不再以字面量写死在管理台源码里（统一引常量）', () => {
    // useState('手机') / 产业: '手机' / ?? '手机' / || '手机' 这类写法
    const literalDefault = /(useState[^\n]*|产业:\s*|\?\?\s*|\|\|\s*)'手机'/;
    const offenders = sources.filter(([name, text]) => name !== 'adminIndustries.ts' && literalDefault.test(text)).map(([name]) => name);
    expect(offenders).toEqual([]);
  });
});
