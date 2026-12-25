// ============================================================
// 产品组卡视觉方案 A（「去内框 · 轻托盘卡片」，2026-12-11）：
// · 外卡 10px 圆角、1px 柔和描边 #e6e6e8、#fafafa 轻底组头、5px 实心灰底编号；
// · 消灭每行产品的外框，组内仅以极淡缩进分隔线隔开，产品行本身不可点击跳转——整组编辑唯一入口为组头「编辑」；
// · 底栏删除通用撤销槽，「添加产品组」以浅蓝虚线框（#f5f9ff + #c7d9f8）占满「清空」左侧，保留黑底「应用」为唯一主 CTA。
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

describe('产品组卡视觉方案 A（去内框轻托盘）与单一编辑入口', () => {
  it('外卡为 10px 圆角 1px 浅边、#fafafa 组头、5px 柔和编号、无 xx款 统计且默认名称不带品牌；产品行无外框；「存为模板」位于「清空全部」左侧', async () => {
    const card = await mountFlyout();
    expect(card.getAttribute('data-basis')).toBe('compare');
    expect(card.style.borderRadius).toBe('10px');
    expect(card.style.borderWidth).toBe('1px');
    expect(card.style.marginTop).toBe('');
    expect(within(card).queryByTestId('group-notch')).toBeNull();
    expect(within(card).queryByTestId('group-split-strip')).toBeNull();

    const headerBar = within(card).getByTestId('group-header-bar');
    const idxBadge = within(headerBar).getByTestId('group-index-badge');
    expect(idxBadge.textContent?.trim()).toBe('1');
    expect(idxBadge.style.borderRadius).toBe('5px');
    expect(idxBadge.style.backgroundColor).toBe('rgb(237, 237, 239)'); // #ededef 柔和实心灰标
    expect(idxBadge.style.color).toBe('rgb(82, 82, 91)'); // #52525b
    const groupName = within(headerBar).getByTestId('group-name').textContent!.trim();
    expect(groupName.length).toBeGreaterThan(0);
    expect(groupName).not.toMatch(/^(Huawei|Apple|Samsung|Xiaomi)\s+/i);
    expect(headerBar.textContent).not.toMatch(/\d+\s*款/);
    expect(within(headerBar).getByTestId('group-strip')).toBeTruthy();
    expect(within(headerBar).getByTestId('group-edit').textContent).toBe('编辑产品');
    expect(within(headerBar).getByTestId('group-save-template')).toBeTruthy();
    expect(within(headerBar).getByTestId('group-delete')).toBeTruthy();

    const metaBar = screen.getByTestId('picker-list-meta-bar');
    const saveTplBtn = within(metaBar).getByTestId('template-save-current');
    const clearBtn = within(screen.getByTestId('view-switch-row')).getByTestId('picker-list-clear');
    expect(saveTplBtn.textContent?.trim()).toBe('存为模板');
    expect(clearBtn.compareDocumentPosition(saveTplBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByTestId('picker-template-toggle'));
    expect(within(screen.getByTestId('template-row')).queryByTestId('template-save-current')).toBeNull();

    // 去内框：产品行无外边框与独立圆角，且不渲染每行重复跳编辑的按钮
    const firstRow = within(card).getAllByTestId('product-group-row')[0];
    expect(firstRow.style.borderStyle).toBe('');
    expect(firstRow.style.borderRadius).toBe('');
    expect(within(firstRow).queryByTestId('product-group-select-trigger')).toBeNull();
  });

  it('视觉方案 A 交互去重：点击卡片、产品行名称与价格区均不跳转；唯一组编辑入口为组头「编辑」按钮', async () => {
    const card = await mountFlyout();
    const firstRow = within(card).getAllByTestId('product-group-row')[0];
    const nameSpan = within(firstRow).getByTestId('product-group-name');
    const priceCell = within(firstRow).getByTestId('product-group-price');

    // 点卡片外框、产品行、产品名文字、价格单元格均停留在列表态（零重复跳转、零误触）
    fireEvent.click(card);
    fireEvent.click(firstRow);
    fireEvent.click(nameSpan);
    fireEvent.click(priceCell);
    expect(screen.queryByTestId('tier-board')).toBeNull();
    expect(screen.queryByTestId('product-cascade')).toBeNull();
    expect(screen.getByTestId('group-card-list')).toBeTruthy();

    // 点击组头「编辑」按钮进入编辑工作区（默认「按产品」）
    fireEvent.click(within(card).getByTestId('group-edit'));
    await screen.findByTestId('product-cascade');

    // 返回列表态后依然保持完整产品组列表
    fireEvent.click(screen.getByTestId('picker-back'));
    await screen.findByTestId('group-card-list');
  });

  it('看板处于「品牌 / 摆位」视图时，打开选品器仍展示完整 10px 圆角的可编辑产品组卡', async () => {
    window.history.replaceState(null, '', '/?p=dashboard&view=columns&lay=placement');
    await mountFlyout();
    const panel = within(screen.getByTestId('product-picker-dropdown'));
    expect(panel.queryByTestId('slot-basis-switch')).toBeNull();
    expect(panel.queryByTestId('picker-readonly-bar')).toBeNull();
    for (const card of screen.getAllByTestId('group-card')) {
      expect(card.getAttribute('data-basis')).toBe('compare');
      expect(card.style.borderRadius).toBe('10px');
      expect(within(card).queryByTestId('group-notch')).toBeNull();
    }
    expect(screen.getByTestId('picker-add-group')).toBeTruthy();
  });
});

describe('底栏「添加产品组」浅蓝虚线全宽按钮与零底栏撤销槽', () => {
  it('「添加产品组」占满清空左侧全部空间（flex: 1 1 0），使用浅蓝虚线框（#f5f9ff + #c7d9f8）', async () => {
    const card = await mountFlyout();
    const firstRow = card.querySelector('[data-testid="product-group-row"]') as HTMLElement;
    const footer = screen.getByTestId('picker-add-group');
    const add = within(footer).getByRole('button', { name: '添加产品组' });

    // 已彻底移除主产品浅蓝底垄断、「多选」按钮及通用底栏撤销槽
    expect(screen.queryByTestId('picker-add-group-multi')).toBeNull();
    expect(within(footer).queryByTestId('mains-undo')).toBeNull();
    expect(within(footer).queryByTestId('group-split-undo-bar')).toBeNull();
    expect(firstRow.style.backgroundColor).toBe('rgb(255, 255, 255)');

    // 「添加产品组」占满应用左侧全部空间，采用浅蓝实线按钮，突出黑底「应用」为主 CTA
    expect(add.style.flex).toBe('1 1 0px');
    expect(add.style.backgroundColor).toBe('rgb(245, 249, 255)'); // #f5f9ff
    expect(add.style.borderStyle).toBe('solid');
    expect(add.style.borderColor).toBe('rgb(199, 217, 248)'); // #c7d9f8
    expect(add.style.color).toBe('rgb(0, 83, 194)'); // selectSoftInk #0053c2
    expect(add.style.fontWeight).toBe('600');
    expect(add.className.split(/\s+/)).toContain('lpl-pk-add');

    // 悬停加深实线蓝边 + 浅蓝底
    const fs = (await import(/* @vite-ignore */ 'node:fs' as string)) as { readFileSync(path: string, encoding: 'utf8'): string };
    const cwd = (globalThis as unknown as { process: { cwd: () => string } }).process.cwd();
    const css = fs.readFileSync(`${cwd}/src/index.css`, 'utf8');
    const rule = new RegExp(`${escapeRe(".lpl-pk-add.lpl-pk-ghost:not([aria-disabled='true']):hover")}\\s*\\{[\\s\\S]*?background:\\s*#e8f1ff\\s*!important;[\\s\\S]*?border-color:\\s*var\\(--pl-link,\\s*#0070f3\\)\\s*!important;[\\s\\S]*?\\}`);
    expect(css).toMatch(rule);
    // 点过规格药丸（焦点留在行内其他按钮）不得触发行首 × 删除按钮常驻；仅悬停整行或焦点落在行首删除槽自身才显现
    expect(css).not.toContain('.lpl-product-row:focus-within .lpl-row-lead.has-delete');
    expect(css).toContain('.lpl-product-row .lpl-row-lead.has-delete:focus-within .lpl-row-delete');
  });
});
