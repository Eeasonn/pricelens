// ============================================================
// 滚动条 token ↔ index.css 锁测（2026-12-03 滚动条重设计）：index.css「滚动条」节与分图
// 横向滑动块的数值必须与 tokens.ts `scrollbar` / `trackColors.rail` 同值（tokens 是唯一来源）。
// 同时守两条 Chrome 121+ 规则：
//  · 除「隐藏滚动条」的 none 外，样式表里不得出现任何元素级 scrollbar-width / scrollbar-color 声明
//    （一旦非 auto，Chrome 会整体忽略该元素的 ::-webkit-scrollbar 规则）；Firefox 回退块只许写在 html 上；
//  · antd 表格自带的 scrollbar-color 必须归零回 auto，否则表格里的滚动条会脱离全站规则。
// 本包没有 @types/node：vitest 默认又把 .css 读成空串（?raw 也一样），所以源码原文经变量说明符
// 动态取 node:fs 读取（运行在 Node；类型断言成用到的最小形状）。
// ============================================================
import { beforeAll, describe, expect, it } from 'vitest';
import { motion, scrollbar, trackColors } from '../tokens';
import { SPLIT_TRACK_PIN_H, SPLIT_TRACK_PIN_W, SPLIT_TRACK_RAIL_H, SPLIT_TRACK_RAIL_TOP } from '../../chart/PriceTrend/SplitTimeTrack';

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

let css = '';
let sources: [string, string][] = [];
beforeAll(async () => {
  const fs = await fsOf();
  const { fileURLToPath } = await urlOf();
  const srcRoot = fileURLToPath(new URL('../../', import.meta.url));
  css = fs.readFileSync(`${srcRoot}index.css`, 'utf8');
  // 正式源码原文：跳过测试与路演 demo
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '__tests__' || entry.name === 'roadshowDemo') continue;
      const full = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(full);
      else if (/\.(tsx|ts)$/.test(entry.name) && !/\.test\./.test(entry.name)) sources.push([full, fs.readFileSync(full, 'utf8')]);
    }
  };
  walk(`${srcRoot}chart`);
  walk(`${srcRoot}components`);
  walk(`${srcRoot}pages`);
  walk(`${srcRoot}state`);
  walk(`${srcRoot}theme`);
});

/** 取某选择器块的声明文本（第一个匹配；块内无嵌套） */
const blockOf = (selector: string): string => {
  const m = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css);
  if (!m) throw new Error(`index.css 里找不到规则 ${selector}`);
  return m[1];
};
const decl = (block: string, prop: string): string => {
  const m = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+?)\\s*(?:;|$)`).exec(block);
  if (!m) throw new Error(`块里没有声明 ${prop}：${block}`);
  return m[1];
};

describe('原生滚动条：index.css 与 tokens.scrollbar 同值', () => {
  it('轨道占位 / 滑块内衬 / 三档颜色 / 最短滑块', () => {
    const track = blockOf('*::-webkit-scrollbar');
    expect(decl(track, 'width')).toBe(`${scrollbar.size}px`);
    expect(decl(track, 'height')).toBe(`${scrollbar.size}px`);
    const thumb = blockOf('*::-webkit-scrollbar-thumb');
    expect(decl(thumb, 'background-color')).toBe(scrollbar.thumb);
    expect(decl(thumb, 'border')).toBe(`${scrollbar.inset}px solid transparent`);
    expect(decl(thumb, 'border-radius')).toBe('999px');
    expect(decl(thumb, 'background-clip')).toBe('padding-box');
    expect(decl(blockOf('*::-webkit-scrollbar-thumb:hover'), 'background-color')).toBe(scrollbar.thumbHover);
    expect(decl(blockOf('*::-webkit-scrollbar-thumb:active'), 'background-color')).toBe(scrollbar.thumbActive);
    expect(decl(blockOf('*::-webkit-scrollbar-thumb:vertical'), 'min-height')).toBe(`${scrollbar.minThumb}px`);
    expect(decl(blockOf('*::-webkit-scrollbar-thumb:horizontal'), 'min-width')).toBe(`${scrollbar.minThumb}px`);
    // 可见粗细 = 占位 − 两侧留白（设计口径 6px：与 macOS 悬浮滚动条同量级）
    expect(scrollbar.size - scrollbar.inset * 2).toBe(6);
  });

  it('轨道与直角透明、不画两端箭头；Firefox 回退用同一组颜色且只写在 html 上', () => {
    const trackBg = blockOf('*::-webkit-scrollbar-track,\n*::-webkit-scrollbar-corner');
    expect(decl(trackBg, 'background')).toBe('transparent');
    expect(decl(blockOf('*::-webkit-scrollbar-button'), 'display')).toBe('none');
    const ff = /@supports not selector\(::-webkit-scrollbar\)\s*\{([\s\S]*?)\n\}/.exec(css);
    expect(ff, '应有 Firefox 回退块').not.toBeNull();
    const body = ff![1];
    expect(body).toMatch(new RegExp(`html\\s*\\{[^}]*scrollbar-width:\\s*thin;[^}]*scrollbar-color:\\s*${scrollbar.thumb} transparent;`));
    // 回退块里除 html 之外不写给任何元素（避免在 Chrome 侧误触发标准属性）
    expect(body.match(/\{/g)?.length).toBe(1);
  });
});

describe('分图横向滑动块：index.css 与 tokens 同值', () => {
  it('轨 = 2px 细线；滑块三档透明灰（鼠标离开 / 在分图区域 / 拖动），档位切换 240ms 过渡', () => {
    const rail = blockOf('.lpl-split-bar-rail');
    expect(decl(rail, 'height')).toBe(`${scrollbar.barRailH}px`);
    expect(decl(rail, 'background')).toBe(scrollbar.barRail);
    const thumb = blockOf('.lpl-split-bar-thumb');
    expect(decl(thumb, 'height')).toBe(`${scrollbar.barThumbH}px`);
    expect(decl(thumb, 'background')).toBe(scrollbar.barThumb);
    expect(decl(thumb, 'border-radius')).toBe('999px');
    expect(decl(thumb, 'cursor')).toBe('grab');
    expect(decl(thumb, 'transition')).toContain(`${motion.base}ms`);
    expect(decl(blockOf('.price-trend-split-body:hover .lpl-split-bar-thumb'), 'background')).toBe(scrollbar.barThumbNear);
    const active = blockOf('.price-trend-split-body .lpl-split-bar-thumb:active,\n.price-trend-split-body .lpl-split-bar-thumb.is-dragging');
    expect(decl(active, 'background')).toBe(scrollbar.barThumbActive);
    expect(decl(active, 'cursor')).toBe('grabbing');
    expect(decl(blockOf('.lpl-split-bar-grip i'), 'background')).toBe(scrollbar.barGrip);
  });
  it('三档递进：离开 < 在分图区域 < 拖动，且都是透明灰（不是实色）', () => {
    const alpha = (c: string): number => Number(/rgba\(\s*23\s*,\s*23\s*,\s*23\s*,\s*([\d.]+)\s*\)/.exec(c)?.[1] ?? NaN);
    expect(alpha(scrollbar.barThumb)).toBeLessThan(alpha(scrollbar.barThumbNear));
    expect(alpha(scrollbar.barThumbNear)).toBeLessThan(alpha(scrollbar.barThumbActive));
    expect(alpha(scrollbar.barThumb)).toBeLessThanOrEqual(0.12); // 偏隐身
    expect(alpha(scrollbar.barThumbActive)).toBeLessThanOrEqual(0.4); // 任何时候都不是「黑线」
  });
  it('时间轨图钉：几何同 SplitTimeTrack 常量、色值同 trackColors', () => {
    const h = blockOf('.lpl-split-track-handle');
    expect(decl(h, 'top')).toBe(`${SPLIT_TRACK_RAIL_TOP}px`);
    expect(decl(h, 'height')).toBe(`${SPLIT_TRACK_RAIL_H}px`);
    const pin = blockOf('.lpl-split-track-pin');
    expect(decl(pin, 'width')).toBe(`${SPLIT_TRACK_PIN_W}px`);
    expect(decl(pin, 'height')).toBe(`${SPLIT_TRACK_PIN_H}px`);
    expect(decl(pin, 'border')).toBe(`1.5px solid ${trackColors.handle}`);
    expect(decl(blockOf('.lpl-split-track-pin i'), 'background')).toBe(trackColors.handle);
    expect(decl(blockOf('.lpl-split-track-handle.is-active .lpl-split-track-pin'), 'background')).toBe(trackColors.handle);
  });
});

describe('选品浮窗列表的纵向滑动块：与分图横向滑动块同一组 token', () => {
  it('轨 = 2px 细线；滑块 = 10px 胶囊，三档透明灰 + 240ms 过渡；握柄同色；列表原生滚动条隐藏', () => {
    const rail = blockOf('.lpl-vbar-rail');
    expect(decl(rail, 'width')).toBe(`${scrollbar.barRailH}px`);
    expect(decl(rail, 'background')).toBe(scrollbar.barRail);
    const thumb = blockOf('.lpl-vbar-thumb');
    expect(decl(thumb, 'width')).toBe(`${scrollbar.barThumbH}px`);
    expect(decl(thumb, 'background')).toBe(scrollbar.barThumb);
    expect(decl(thumb, 'border-radius')).toBe('999px');
    expect(decl(thumb, 'cursor')).toBe('grab');
    expect(decl(thumb, 'transition')).toContain(`${motion.base}ms`);
    expect(decl(blockOf('.lpl-vbar-row:hover .lpl-vbar-thumb'), 'background')).toBe(scrollbar.barThumbNear);
    const active = blockOf('.lpl-vbar-row .lpl-vbar-thumb:active,\n.lpl-vbar-thumb.is-dragging');
    expect(decl(active, 'background')).toBe(scrollbar.barThumbActive);
    expect(decl(active, 'cursor')).toBe('grabbing');
    expect(decl(blockOf('.lpl-vbar-grip i'), 'background')).toBe(scrollbar.barGrip);
    // 列表自身的原生滚动条隐藏（滚动条只留这一条同款滑动块）
    expect(decl(blockOf('.lpl-picker-list'), 'scrollbar-width')).toBe('none');
    expect(decl(blockOf('.lpl-picker-list::-webkit-scrollbar'), 'display')).toBe('none');
  });
});

describe('Chrome 121+ 守卫：不让标准属性顶掉 ::-webkit-scrollbar 规则', () => {
  // describe 体在收集阶段执行（早于 beforeAll），所以要在用例里现算
  const withoutFirefoxFallback = (): string => css.replace(/@supports not selector\(::-webkit-scrollbar\)\s*\{[\s\S]*?\n\}/, '');

  it('样式表里 scrollbar-width 只许是「隐藏」的 none', () => {
    const values = [...withoutFirefoxFallback().matchAll(/scrollbar-width\s*:\s*([^;]+);/g)].map((m) => m[1].trim());
    expect(values.length).toBeGreaterThan(0); // 分离轨道 / 页签行 / 图例带等确有隐藏滚动条
    expect([...new Set(values)]).toEqual(['none']);
  });

  it('样式表里 scrollbar-color 只许是归零的 auto，且 antd 表格归零规则在位', () => {
    const values = [...withoutFirefoxFallback().matchAll(/scrollbar-color\s*:\s*([^;]+);/g)].map((m) => m[1].trim());
    expect([...new Set(values)]).toEqual(['auto']);
    expect(withoutFirefoxFallback()).toMatch(/\.ant-table-wrapper \.ant-table\.ant-table\s*\{\s*scrollbar-color:\s*auto;/);
  });

  it('组件内联样式同样不写非 none 的 scrollbarWidth / scrollbarColor', () => {
    // 原生滚动条在 macOS 悬浮自动隐藏 → 分离轨道 / 页签行 / 图例带用内联 scrollbarWidth: 'none' 隐藏
    expect(sources.length).toBeGreaterThan(100); // 确实扫到了源码，而不是空集合放行
    const offenders: string[] = [];
    for (const [path, text] of sources) {
      for (const m of text.matchAll(/scrollbar(?:Width|Color)\s*[:=]\s*['"`]([^'"`]+)['"`]/g)) {
        if (m[1] !== 'none') offenders.push(`${path.split('/').pop()}: ${m[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});


