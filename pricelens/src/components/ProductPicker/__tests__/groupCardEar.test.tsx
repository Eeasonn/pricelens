// ============================================================
// 产品组卡「耳」与外/内圆角统一 + 「添加产品组」底色（2026-12-07）：
// · 外轮廓（卡身 5 处凸角含右下角 + 耳顶 2 角 + 凹圆角）全部统一 R = 8；
// · 卡内产品行严格同心圆角 R = 8 - 4 = 4（G.rowRadius）；
// · 凹圆角用精确 1px SVG 圆弧（中心线半径 8.5 → 内侧 8px）无缝衔接耳左边线与卡身顶边线。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { FiltersProvider } from '../../../state/FiltersContext';
import { color, selectSoft } from '../../../theme/tokens';
import ProductPickerFlyout from '../ProductPickerModal';
import { SlotUiProvider } from '../slotUi';

const TAB_W = 76; // 耳宽（GroupCardList TAB_W）
const TAB_H = 26; // 耳高（元素比它高 1px：下沿压住卡身顶边线）
const R = 8; // 统一外圆角 & 凹圆角半径

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=dashboard');
  sessionStorage.clear();
  try {
    (window as { localStorage?: Storage }).localStorage?.clear();
  } catch { /* Node 26 无 localStorage 时等同已清 */ }
});
afterEach(cleanup);

const mountFlyout = async (): Promise<HTMLElement> => {
  render(
    <AntdApp>
      <FiltersProvider>
        <SlotUiProvider>
          <ProductPickerFlyout open onOpenChange={() => undefined}>
            <button type="button">产业与产品</button>
          </ProductPickerFlyout>
        </SlotUiProvider>
      </FiltersProvider>
    </AntdApp>,
  );
  await screen.findByTestId('group-card-list');
  return screen.getAllByTestId('group-card')[0];
};

const num = (value: string): number => Number.parseFloat(value);
const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

describe('产品组卡「耳」与统一 R 角过渡', () => {
  it('外轮廓 5 凸角与耳顶角、SVG 凹圆角统一 R=8，卡内产品行同心 R=4', async () => {
    const card = await mountFlyout();
    expect(card.getAttribute('data-basis')).toBe('compare'); // 产品组卡才有耳
    expect(card.style.borderRadius).toBe('8px 0 8px 8px');
    const strip = within(card).getByTestId('group-strip');
    expect(strip.style.borderRadius).toBe('8px 8px 0 0');
    const firstRow = within(card).getAllByTestId('product-group-row')[0];
    expect(firstRow.style.borderRadius).toBe('4px');
    const notch = within(card).getByTestId('group-notch');

    // 耳：right: −1（右缘伸到卡身外沿）、宽 76 → 左边线外沿在卡身内沿右缘往左 75 处
    expect(num(strip.style.right)).toBe(-1);
    expect(num(strip.style.width)).toBe(TAB_W);
    const earLeft = num(strip.style.width) + num(strip.style.right);
    expect(earLeft).toBe(TAB_W - 1);

    // 块：右缘比耳的左边线再过去 1px（盖住那条线）、左缘到耳左边线 = 半径（弧的圆心）、宽 = 半径 + 2
    expect(num(notch.style.right)).toBe(earLeft - 2);
    expect(num(notch.style.right) + num(notch.style.width)).toBe(earLeft + R);
    expect(num(notch.style.width)).toBe(R + 2);
    expect(num(notch.style.height)).toBe(R + 1);

    // 纵向：耳与块的下沿都落在卡身内沿顶（盖住卡身顶边线 y ∈ [−1, 0]），块的上沿 = 顶边线往上一个半径
    expect(num(strip.style.height)).toBe(TAB_H + 1);
    expect(num(strip.style.top) + num(strip.style.height)).toBe(0);
    expect(num(notch.style.top)).toBe(-1 - R);
    expect(num(notch.style.top) + num(notch.style.height)).toBe(0);

    // SVG 精确 1px 圆弧（R + 0.5 中心线 → 内缘净半径 R=8px），不接指针事件
    const svg = notch.querySelector('svg');
    expect(svg).toBeTruthy();
    const paths = [...svg!.querySelectorAll('path')];
    expect(paths.length).toBe(2);
    expect(paths[1].getAttribute('d')).toContain(`A ${R + 0.5} ${R + 0.5}`);
    expect(paths[1].getAttribute('stroke')).toBe(color.hairline);
    expect(notch.style.pointerEvents).toBe('none');
    expect(notch.getAttribute('aria-hidden')).toBe('true');

    // 先「耳」后「块」：块画在耳上面，才盖得住耳左边线的最下一小段
    expect(strip.compareDocumentPosition(notch) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('切到「品牌」：品牌卡没有耳、也没有凹圆角，且列表只读并带「去产品组编辑」引导', async () => {
    await mountFlyout();
    const panel = within(screen.getByTestId('product-picker-dropdown'));
    const item = panel.getByText('品牌').closest('.ant-segmented-item');
    fireEvent.click(within(item as HTMLElement).getByRole('radio'));
    await waitFor(() => {
      if (screen.queryByTestId('group-notch') !== null) throw new Error('品牌卡上还有凹圆角');
    });
    for (const card of screen.getAllByTestId('group-card')) {
      expect(card.getAttribute('data-basis')).toBe('brand');
      expect(within(card).queryByTestId('group-notch')).toBeNull();
      expect(within(card).queryByTestId('product-group-select-trigger')).toBeNull();
    }
    expect(screen.queryByTestId('picker-add-group')).toBeNull();
    expect(screen.getByTestId('picker-readonly-bar').textContent).toContain('品牌视图仅预览');
    expect(screen.getByTestId('picker-switch-to-group-edit').textContent).toBe('去产品组编辑');
  });
});

describe('「添加产品组」底色', () => {
  it('底色 = 主品行的浅蓝（不是灰）、字色 ink；悬停规则给的是选中浅蓝而不是 ghost 的灰', async () => {
    const card = await mountFlyout();
    const mainRow = card.querySelector('[data-testid="product-group-row"][data-main="true"]') as HTMLElement;
    const add = screen.getByRole('button', { name: '添加产品组' });
    const multi = screen.getByTestId('picker-add-group-multi');

    expect(mainRow.style.backgroundColor).toBe('rgb(243, 248, 255)');
    expect(add.style.backgroundColor).toBe(mainRow.style.backgroundColor);
    expect(add.style.backgroundColor).not.toBe('rgb(245, 245, 245)'); // canvasSoft2
    expect(add.style.color).toBe('rgb(23, 23, 23)'); // ink
    expect(add.className.split(/\s+/)).toContain('lpl-pk-add');

    // 「多选」不受影响：白底
    expect(multi.style.backgroundColor).toBe('rgb(255, 255, 255)');

    // 悬停：ghost 的 #f5f5f5 灰底被 .lpl-pk-add 的选中浅蓝顶掉（选择器多一个类，压得住 ghost 的 !important）
    const fs = (await import(/* @vite-ignore */ 'node:fs' as string)) as { readFileSync(path: string, encoding: 'utf8'): string };
    // vitest（jsdom）里 import.meta.url 是 '/src/…' 形态，解析不成磁盘路径——按进程工作目录（pricelens/）读
    const cwd = (globalThis as unknown as { process: { cwd: () => string } }).process.cwd();
    const css = fs.readFileSync(`${cwd}/src/index.css`, 'utf8');
    const rule = new RegExp(`${escapeRe(".lpl-pk-add.lpl-pk-ghost:not([aria-disabled='true']):hover")}\\s*\\{\\s*background:\\s*${escapeRe(selectSoft)}\\s*!important;\\s*\\}`);
    expect(css).toMatch(rule);
  });
});
