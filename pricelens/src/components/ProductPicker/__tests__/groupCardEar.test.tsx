// ============================================================
// 产品组卡完整圆角矩形（去异形耳）+ 全宽显眼蓝底「添加产品组」（2026-12-11）：
// · 所有产品组卡统一采用完整圆角矩形（borderRadius = 8px），不再有异形凸耳 / SVG 凹角；
// · 顶栏内嵌于卡片顶部（图表图标 + 组名 + 款数 + 可选「按对标拆组」 + 存为模板 / 删除）；
// · 卡内产品行严格同心圆角 R = 8 - 4 = 4（G.rowRadius）；
// · 底栏删除通用撤销槽，「添加产品组」以蓝底蓝边（selectSoft + selectAccent）占满「清空」左侧全部空间。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { FiltersProvider } from '../../../state/FiltersContext';
import ProductPickerFlyout from '../ProductPickerModal';
import { SlotUiProvider } from '../slotUi';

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

const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

describe('产品组卡完整圆角矩形（去异形耳）与顶栏内嵌结构', () => {
  it('卡片外轮廓为加粗完整 8px 圆角矩形、左上角带圆形编号、无 xx款 统计且默认名称不带品牌；模板栏为「全部存为模板」', async () => {
    const card = await mountFlyout();
    expect(card.getAttribute('data-basis')).toBe('compare');
    expect(card.style.borderRadius).toBe('8px');
    expect(card.style.borderWidth).toBe('1.5px');
    expect(card.style.marginTop).toBe('');
    expect(within(card).queryByTestId('group-notch')).toBeNull();
    expect(within(card).queryByTestId('group-split-strip')).toBeNull();

    const headerBar = within(card).getByTestId('group-header-bar');
    const idxBadge = within(headerBar).getByTestId('group-index-badge');
    expect(idxBadge.textContent?.trim()).toBe('1');
    expect(idxBadge.style.borderRadius).toBe('999px');
    expect(idxBadge.style.borderColor).toBe('rgb(212, 212, 212)'); // 与卡片外框 #d4d4d4 同色
    expect(idxBadge.style.color).toBe('rgb(115, 115, 115)'); // 柔和中性灰，不再发黑
    const groupName = within(headerBar).getByTestId('group-name').textContent!.trim();
    expect(groupName.length).toBeGreaterThan(0);
    expect(groupName).not.toMatch(/^(Huawei|Apple|Samsung|Xiaomi)\s+/i);
    expect(headerBar.textContent).not.toMatch(/\d+\s*款/);
    expect(within(headerBar).getByTestId('group-strip')).toBeTruthy();
    expect(within(headerBar).getByTestId('group-edit').textContent).toBe('编辑');
    expect(within(headerBar).getByTestId('group-save-template')).toBeTruthy();
    expect(within(headerBar).getByTestId('group-delete')).toBeTruthy();

    expect(screen.getByTestId('template-save-current').textContent).toContain('全部存为模板');

    const firstRow = within(card).getAllByTestId('product-group-row')[0];
    expect(firstRow.style.borderRadius).toBe('4px');
  });

  it('方案 A 热区隔离：点击卡片空白、行空白与价格区均不误触跳进编辑态；仅点名称文字或顶栏「编辑」按钮进入工作区', async () => {
    const card = await mountFlyout();
    const firstRow = within(card).getAllByTestId('product-group-row')[0];
    const priceCell = within(firstRow).getByTestId('product-group-price');

    // 点卡片外框空白、行容器空白、价格单元格均停留在列表态（零误触）
    fireEvent.click(card);
    fireEvent.click(firstRow);
    fireEvent.click(priceCell);
    expect(screen.queryByTestId('tier-board')).toBeNull();
    expect(screen.getByTestId('group-card-list')).toBeTruthy();

    // 点击名称按钮进入编辑工作区
    fireEvent.click(within(firstRow).getByTestId('product-group-select-trigger'));
    await screen.findByTestId('tier-board');

    // 返回列表态后，点击顶栏「编辑」按钮也能进入编辑工作区
    fireEvent.click(screen.getByTestId('picker-back'));
    await screen.findByTestId('group-card-list');
    fireEvent.click(within(screen.getAllByTestId('group-card')[0]).getByTestId('group-edit'));
    await screen.findByTestId('tier-board');
  });

  it('看板处于「品牌 / 摆位」视图时，打开选品器仍展示完整圆角矩形的可编辑产品组卡', async () => {
    window.history.replaceState(null, '', '/?p=dashboard&view=columns&lay=placement');
    await mountFlyout();
    const panel = within(screen.getByTestId('product-picker-dropdown'));
    expect(panel.queryByTestId('slot-basis-switch')).toBeNull();
    expect(panel.queryByTestId('picker-readonly-bar')).toBeNull();
    for (const card of screen.getAllByTestId('group-card')) {
      expect(card.getAttribute('data-basis')).toBe('compare');
      expect(card.style.borderRadius).toBe('8px');
      expect(within(card).queryByTestId('group-notch')).toBeNull();
    }
    expect(screen.getByTestId('picker-add-group')).toBeTruthy();
  });
});

describe('底栏「添加产品组」全宽蓝底高识别按钮与零底栏撤销槽', () => {
  it('「添加产品组」占满清空左侧全部空间（flex: 1 1 0），使用 selectSoft 蓝底 + selectAccent 蓝边 + selectSoftInk 深蓝加粗字', async () => {
    const card = await mountFlyout();
    const firstRow = card.querySelector('[data-testid="product-group-row"]') as HTMLElement;
    const footer = screen.getByTestId('picker-add-group');
    const add = within(footer).getByRole('button', { name: '添加产品组' });

    // 已彻底移除主产品浅蓝底垄断、「多选」按钮及通用底栏撤销槽
    expect(screen.queryByTestId('picker-add-group-multi')).toBeNull();
    expect(within(footer).queryByTestId('mains-undo')).toBeNull();
    expect(within(footer).queryByTestId('group-split-undo-bar')).toBeNull();
    expect(firstRow.style.backgroundColor).toBe('rgb(255, 255, 255)');

    // 「添加产品组」占满清空左侧全部空间并显著突出
    expect(add.style.flex).toBe('1 1 0px');
    expect(add.style.backgroundColor).toBe('rgb(232, 241, 255)'); // selectSoft #e8f1ff
    expect(add.style.borderColor).toBe('rgb(0, 112, 243)'); // selectAccent #0070f3
    expect(add.style.color).toBe('rgb(0, 83, 194)'); // selectSoftInk #0053c2
    expect(add.style.fontWeight).toBe('600');
    expect(add.className.split(/\s+/)).toContain('lpl-pk-add');

    // 悬停加深一档蓝（#d8e8ff），压住 ghost 灰底
    const fs = (await import(/* @vite-ignore */ 'node:fs' as string)) as { readFileSync(path: string, encoding: 'utf8'): string };
    const cwd = (globalThis as unknown as { process: { cwd: () => string } }).process.cwd();
    const css = fs.readFileSync(`${cwd}/src/index.css`, 'utf8');
    const rule = new RegExp(`${escapeRe(".lpl-pk-add.lpl-pk-ghost:not([aria-disabled='true']):hover")}\\s*\\{\\s*background:\\s*#d8e8ff\\s*!important;\\s*\\}`);
    expect(css).toMatch(rule);
    // 点过规格药丸（焦点留在行内其他按钮）不得触发行首 × 删除按钮常驻；仅悬停整行或焦点落在行首删除槽自身才显现
    expect(css).not.toContain('.lpl-product-row:focus-within .lpl-row-lead.has-delete');
    expect(css).toContain('.lpl-product-row .lpl-row-lead.has-delete:focus-within .lpl-row-delete');
  });
});
