// ============================================================
// 2026-12-13 全链路走查整改回归测试（Engineer 3）：
// · §3.1 存为模板：comboSignature 纳入主品+对比品+组名；saveScopedCombo 新名必新建、仅同名原地覆盖；
//        SaveTemplateDialog 改名即切新建；单卡/多卡存本国模板自动过滤跨国无数据项并拦截全空死模板
// · §3.2 组卡排序（↑/↓ 与拖拽）、M2 模板编辑未保存脏守卫（外点/切产业/切其他模板确认）+ 保存模板/保存并应用双动作、
//        工作区 ← 返回产品组自动暂存 + 显式取消 + 顶栏「编辑第 N 组 · <组名>」已移除、
//        0 组时 dispatchPickerControl({ open: true, startCreate: true }) 直入新建工作区
// · §3.3 平台切换同型号同规格代表色 SKU 无损重映射 + 0 价型号保留不删组 + 非默认平台 F5 重载无损保组 +
//        PlatformSelect 旧 shop/seller/多平台一键恢复平台口径 + TemplateRow 精准区分当前平台无数据 vs 当前国家无数据
// · §3.4.2 & §3.5 DisplayBasisSwitch 任意四档退出 sub=platforms；TimeBox 非自适应锁定态「回到最新」恢复默认近段窗口
// ============================================================
// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App as AntdApp } from 'antd';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { dimChannel, dimProduct } from '../../../data';
import { defaultPlatformOf, pricedSkuSetForScope, representativeColorSku } from '../../../dataModel/aggregate';
import { dataBucketRange, defaultTailBuckets, enumerateBuckets } from '../../../chart/PriceTrend/helpers';
import { PageProvider } from '../../../state/PageContext';
import { ChartContentProvider, useChartContent } from '../../../state/chartContent';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersActions, FiltersState, MainProduct, PlatformSelection, ProductSelection } from '../../../state/filtersTypes';
import { LPL } from '../../../state/lplKeys';
import { selKey } from '../../../state/mainSelection';
import PlatformSelect from '../../FilterBar/PlatformSelect';
import TimeBox, { scopeBucketCoverageOf } from '../../FilterBar/TimeBox';
import DisplayBasisSwitch from '../DisplayBasisSwitch';
import ProductPickerFlyout, { dispatchPickerControl } from '../ProductPickerModal';
import { SlotUiProvider, useSlotUi } from '../slotUi';
import { comboSignature, readCombosByScope, readScopedCombos, saveScopedCombo } from '../combos';

function installStorage(): void {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    const w = window as unknown as Record<string, Storage | undefined>;
    if (w[name] && typeof w[name]!.clear === 'function') continue;
    const mem = new Map<string, string>();
    const shim: Storage = {
      getItem: (k) => mem.get(k) ?? null,
      setItem: (k, v) => void mem.set(k, String(v)),
      removeItem: (k) => void mem.delete(k),
      clear: () => void mem.clear(),
      key: (i) => [...mem.keys()][i] ?? null,
      get length() {
        return mem.size;
      },
    };
    Object.defineProperty(window, name, { configurable: true, writable: true, value: shim });
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: shim });
  }
}

const localPhoneSels = (cc: string, ownOnly?: boolean): ProductSelection[] => {
  const rows = dimProduct.filter(
    (p) =>
      p.industry === 'phone'
      && p.countries.includes(cc)
      && p.romram !== '—'
      && (ownOnly == null || p.is_own === ownOnly),
  );
  const seen = new Set<string>();
  const out: ProductSelection[] = [];
  for (const r of rows) {
    const k = `${r.model_id}|${r.romram.replace(/\s+/g, '')}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ modelId: r.model_id, romram: r.romram, skuIds: [r.sku_id] });
  }
  return out;
};

const foreignOnlyPhoneSel = (cc: string): ProductSelection => {
  const localModels = new Set(
    dimProduct.filter((p) => p.industry === 'phone' && p.countries.includes(cc)).map((p) => p.model_id),
  );
  const hit = dimProduct.find(
    (p) => p.industry === 'phone' && p.romram !== '—' && !localModels.has(p.model_id) && p.countries.length > 0,
  );
  if (!hit) throw new Error(`No foreign-only phone found for ${cc}`);
  return { modelId: hit.model_id, romram: hit.romram, skuIds: [hit.sku_id] };
};

beforeEach(() => {
  installStorage();
  window.history.replaceState(null, '', '/?p=dashboard&c=SA&i=phone');
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('§3.1 存为模板：不同竞品/新名称绝不误覆盖 + 单卡跨国产品存本国模板安全守卫', () => {
  it('comboSignature 区分同主品不同竞品与组名；saveScopedCombo 输入新名称一律新建，SaveTemplateDialog 改名即切换为新建模板', async () => {
    const owns = localPhoneSels('SA', true);
    const cmps = localPhoneSels('SA', false);
    const main = owns[0];
    const cardVsAppleSamsung: MainProduct = { id: 'g-1', main, compares: [cmps[0], cmps[1]], auto: false };
    const cardVsXiaomiHonor: MainProduct = { id: 'g-2', main, compares: [cmps[2], cmps[3]], auto: false };
    const cardLabeled: MainProduct = { id: 'g-3', label: '渠道专供组', main, compares: [cmps[0], cmps[1]], auto: false };

    expect(comboSignature([cardVsAppleSamsung])).not.toBe(comboSignature([cardVsXiaomiHonor]));
    expect(comboSignature([cardVsAppleSamsung])).not.toBe(comboSignature([cardLabeled]));

    // 1) saveScopedCombo：先存「Mate vs 苹果三星」，再以同主品不同竞品存「Mate vs 小米荣耀」，甚至同内容新名存「Mate 备份」→ 全部新建不覆盖
    const r1 = saveScopedCombo({
      industry: 'phone',
      countryCode: 'SA',
      scope: 'country',
      label: 'Mate vs 苹果三星',
      cards: [cardVsAppleSamsung],
    });
    expect(r1.ok && !r1.updated).toBe(true);

    const r2 = saveScopedCombo({
      industry: 'phone',
      countryCode: 'SA',
      scope: 'country',
      label: 'Mate vs 小米荣耀',
      cards: [cardVsXiaomiHonor],
    });
    expect(r2.ok && !r2.updated).toBe(true);

    const r3 = saveScopedCombo({
      industry: 'phone',
      countryCode: 'SA',
      scope: 'country',
      label: 'Mate 备份',
      cards: [cardVsAppleSamsung],
    });
    expect(r3.ok && !r3.updated).toBe(true);
    expect(readScopedCombos('phone', 'SA').country.map((c) => c.label)).toEqual([
      'Mate 备份',
      'Mate vs 小米荣耀',
      'Mate vs 苹果三星',
    ]);

    // 同名保存才原地覆盖更新
    const rUpdate = saveScopedCombo({
      industry: 'phone',
      countryCode: 'SA',
      scope: 'country',
      label: 'Mate vs 苹果三星',
      cards: [cardLabeled],
    });
    expect(rUpdate.ok && rUpdate.updated).toBe(true);
    expect(readScopedCombos('phone', 'SA').country).toHaveLength(3);

    // 2) SaveTemplateDialog UI：精确签名匹配时初始标题为「更新模板」；一旦改名为新名字立刻切为「存为模板」并新增模板
    localStorage.clear();
    saveScopedCombo({
      industry: 'phone',
      countryCode: 'SA',
      scope: 'country',
      label: '旗舰组A',
      cards: [cardVsAppleSamsung],
    });

    let actions: FiltersActions | null = null;
    function Probe() {
      actions = useFilters().actions;
      return null;
    }
    render(
      <AntdApp>
        <FiltersProvider>
          <SlotUiProvider>
            <Probe />
            <ProductPickerFlyout open onOpenChange={() => undefined}>
              <button type="button">产业与产品</button>
            </ProductPickerFlyout>
          </SlotUiProvider>
        </FiltersProvider>
      </AntdApp>,
    );
    await screen.findByTestId('group-card-list');
    act(() => actions!.setMains([cardVsAppleSamsung]));
    await waitFor(() => expect(screen.getAllByTestId('group-card')).toHaveLength(1));

    fireEvent.click(screen.getByTestId('group-save-template'));
    expect(await screen.findByText('更新模板')).toBeTruthy();
    const input = screen.getByPlaceholderText('模板名称') as HTMLInputElement;
    expect(input.value).toBe('旗舰组A');

    fireEvent.change(input, { target: { value: '旗舰组B' } });
    expect(screen.getByText('存为模板', { selector: '.ant-modal-title' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /保\s*存/ }));

    expect(await screen.findByText('已存为模板「旗舰组B」')).toBeTruthy();
    expect(readScopedCombos('phone', 'SA').country.map((c) => c.label)).toEqual(['旗舰组B', '旗舰组A']);
  });

  it('单卡点「存为模板」选本国时：纯他国产品拦截并引导产业公共模板；含部分他国产品自动剔除防死模板', async () => {
    const localOwn = localPhoneSels('SA', true)[0];
    const foreign = foreignOnlyPhoneSel('SA');

    // 准备含 2 张卡的公共模板：卡 1 纯他国产品，卡 2 本国 + 他国混合
    saveScopedCombo({
      industry: 'phone',
      countryCode: 'RU',
      scope: 'public',
      label: '跨国源模板',
      cards: [
        { id: 'pure-foreign', main: foreign, compares: [], auto: false },
        { id: 'mixed-card', main: localOwn, compares: [foreign], auto: false },
      ],
    });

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
    fireEvent.click(screen.getByTestId('picker-template-toggle'));
    const pubRow = await screen.findByTestId('template-row-public');
    fireEvent.click(within(pubRow).getByTestId('template-chip-edit'));
    await screen.findByTestId('template-edit-banner');

    // 1) 对纯他国卡点单卡「存为模板」→ 本国层级报错拦截并提示切产业公共模板
    const saveBtns = screen.getAllByTestId('group-save-template');
    fireEvent.click(saveBtns[0]);
    const emptyAlert = await screen.findByTestId('save-template-country-empty-alert');
    expect(emptyAlert.textContent).toContain('产业公共模板');
    const modalDialog = emptyAlert.closest('[role="dialog"]') as HTMLElement;
    const okBtn = within(modalDialog).getByRole('button', { name: /^保\s*存$/ }) as HTMLButtonElement;
    expect(okBtn.disabled).toBe(true);
    fireEvent.click(within(modalDialog).getByRole('button', { name: /^取\s*消$/ }));
    await waitFor(() => expect(screen.queryByTestId('save-template-country-empty-alert')).toBeNull());

    // 2) 对混合卡点单卡「存为模板」→ 提示自动剔除 1 款本国无数据产品，保存后本国模板仅含本国在售产品
    fireEvent.click(screen.getAllByTestId('group-save-template')[1]);
    const pruneHint = await screen.findByTestId('save-template-country-prune-hint');
    expect(pruneHint.textContent).toContain('自动剔除');
    const modalDialog2 = pruneHint.closest('[role="dialog"]') as HTMLElement;
    fireEvent.change(within(modalDialog2).getByPlaceholderText('模板名称'), { target: { value: '清洗后本国单卡' } });
    fireEvent.click(within(modalDialog2).getByRole('button', { name: /^保\s*存$/ }));

    await waitFor(() => expect(readCombosByScope('phone', 'country', 'SA')).toHaveLength(1));
    const savedCountry = readCombosByScope('phone', 'country', 'SA')[0];
    expect(savedCountry.label).toBe('清洗后本国单卡');
    const savedSels = [savedCountry.cards[0].main, ...savedCountry.cards[0].compares]
      .filter((s): s is ProductSelection => s != null)
      .map(selKey);
    expect(savedSels).toEqual([selKey(localOwn)]);
  });
});

describe('§3.2 组排序、模板编辑脏守卫 & 保存并应用、工作区返回暂存/取消/切组与 0 组直入新建', () => {
  it('产品组列表支持 ↑ / ↓ 排序按钮（首尾自动禁用）且重排同步写回看板', async () => {
    const owns = localPhoneSels('SA', true);
    let latest: FiltersState | null = null;
    let actions: FiltersActions | null = null;
    function Probe() {
      const ctx = useFilters();
      latest = ctx.state;
      actions = ctx.actions;
      return null;
    }
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <AntdApp>
          <FiltersProvider>
            <SlotUiProvider>
              <Probe />
              <ProductPickerFlyout open={open} onOpenChange={setOpen}>
                <button type="button">产业与产品</button>
              </ProductPickerFlyout>
            </SlotUiProvider>
          </FiltersProvider>
        </AntdApp>
      );
    }
    render(<Harness />);
    await screen.findByTestId('group-card-list');
    act(() => {
      actions!.setMains([
        { id: 'ord-1', label: '第一组', main: owns[0], compares: [], auto: false },
        { id: 'ord-2', label: '第二组', main: owns[1], compares: [], auto: false },
        { id: 'ord-3', label: '第三组', main: owns[2] ?? owns[0], compares: [], auto: false },
      ]);
    });
    await waitFor(() => expect(screen.getAllByTestId('group-card')).toHaveLength(3));

    // 2026-12-14 Eason：卡头不再渲染冗余的 ↑ / ↓ 按钮，排序通过卡头拖拽保留兜底
    expect(screen.queryByTestId('group-move-up')).toBeNull();
    expect(screen.queryByTestId('group-move-down')).toBeNull();

    // 通过拖拽卡头把第 1 组移到第 2 位，再把第 3 组移到第 2 位
    const dragMove = (fromIdx: number, toIdx: number) => {
      const headers = screen.getAllByTestId('group-header-bar');
      const cards = screen.getAllByTestId('group-card');
      const dt = {
        effectAllowed: 'move',
        setData: () => {},
        getData: () => String(fromIdx),
      };
      fireEvent.dragStart(headers[fromIdx], { dataTransfer: dt });
      fireEvent.dragOver(cards[toIdx], { dataTransfer: dt });
      fireEvent.drop(cards[toIdx], { dataTransfer: dt });
      fireEvent.dragEnd(headers[fromIdx], { dataTransfer: dt });
    };

    dragMove(0, 1);
    expect(screen.getAllByTestId('group-name').map((el) => el.textContent)).toEqual(['第二组', '第一组', '第三组']);

    dragMove(2, 1);
    expect(screen.getAllByTestId('group-name').map((el) => el.textContent)).toEqual(['第二组', '第三组', '第一组']);

    fireEvent.click(screen.getByTestId('picker-list-apply'));
    await waitFor(() => expect(latest!.mains.map((c) => c.label)).toEqual(['第二组', '第三组', '第一组']));
  });

  it('正在编辑模板：脏态外点 / 切产业 / 点另一模板 ✎ 均弹二次确认；支持「保存模板」保原看板与「保存并应用」直达看板', async () => {
    const owns = localPhoneSels('SA', true);
    saveScopedCombo({
      industry: 'phone',
      countryCode: 'SA',
      scope: 'country',
      label: '模板一',
      cards: [{ id: 't1', label: '模板一组', main: owns[0], compares: [], auto: false }],
    });
    saveScopedCombo({
      industry: 'phone',
      countryCode: 'SA',
      scope: 'country',
      label: '模板二',
      cards: [{ id: 't2', label: '模板二组', main: owns[1], compares: [], auto: false }],
    });

    let latest: FiltersState | null = null;
    let actions: FiltersActions | null = null;
    function Probe() {
      const ctx = useFilters();
      latest = ctx.state;
      actions = ctx.actions;
      return null;
    }
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <AntdApp>
          <FiltersProvider>
            <SlotUiProvider>
              <Probe />
              <div data-testid="outside-area">外部空白</div>
              <ProductPickerFlyout open={open} onOpenChange={setOpen}>
                <button type="button" onClick={() => setOpen(true)}>产业与产品</button>
              </ProductPickerFlyout>
            </SlotUiProvider>
          </FiltersProvider>
        </AntdApp>
      );
    }
    render(<Harness />);
    await screen.findByTestId('group-card-list');
    act(() => {
      actions!.setMains([{ id: 'dash-orig', label: '原看板组', main: owns[1], compares: [], auto: false }]);
    });
    await waitFor(() => expect(screen.getByTestId('group-name').textContent).toBe('原看板组'));

    // 进入编辑「模板一」并改名制造脏态
    fireEvent.click(screen.getByTestId('picker-template-toggle'));
    fireEvent.click(screen.getByLabelText('编辑模板 模板一'));
    await screen.findByTestId('template-edit-banner');
    fireEvent.change(screen.getByTestId('template-edit-name'), { target: { value: '模板一新名' } });

    // A. 点浮窗外部 → 拦截并弹确认框「模板修改尚未保存，确定放弃当前修改？」；点「继续编辑」保留现场
    fireEvent.mouseDown(screen.getByTestId('outside-area'));
    const confirmModal = await screen.findByTestId('template-dirty-confirm-modal');
    expect(confirmModal.textContent).toContain('模板修改尚未保存，确定放弃当前修改？');
    fireEvent.click(screen.getByRole('button', { name: /继续编辑/ }));
    await waitFor(() => expect(screen.queryByTestId('template-dirty-confirm-modal')).toBeNull());
    expect((screen.getByTestId('template-edit-name') as HTMLInputElement).value).toBe('模板一新名');

    // B. 点另一模板「模板二」的 ✎ → 同样弹确认；点「继续编辑」保留
    fireEvent.click(screen.getByLabelText('编辑模板 模板二'));
    expect(await screen.findByTestId('template-dirty-confirm-modal')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /继续编辑/ }));
    await waitFor(() => expect(screen.queryByTestId('template-dirty-confirm-modal')).toBeNull());

    // C. 切产业 → 同样弹确认；点「继续编辑」保留当前手机产业与修改
    const seg = within(screen.getByTestId('view-switch-row')).getByRole('radiogroup', { name: '产业' });
    fireEvent.click(within(seg).getByText('平板'));
    expect(await screen.findByTestId('template-dirty-confirm-modal')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /继续编辑/ }));
    await waitFor(() => expect(screen.queryByTestId('template-dirty-confirm-modal')).toBeNull());
    expect(latest!.industry).toBe('phone');

    // D. 点底栏「保存模板」→ 提示「已保存模板「模板一新名」」且原看板选品保持「原看板组」不变
    fireEvent.click(screen.getByTestId('picker-list-save-template'));
    expect(await screen.findByText('已保存模板「模板一新名」')).toBeTruthy();
    expect(latest!.mains.map((c) => c.label)).toEqual(['原看板组']);

    // E. 再次点 ✎ 编辑「模板一新名」并点底栏「保存并应用」→ 模板保存 + 直接应用到看板 + 收起浮窗
    fireEvent.click(screen.getByLabelText('编辑模板 模板一新名'));
    await screen.findByTestId('template-edit-banner');
    fireEvent.change(screen.getByTestId('template-edit-name'), { target: { value: '模板一直达看板' } });
    fireEvent.click(screen.getByTestId('picker-list-save-and-apply-template'));
    await waitFor(() => expect(latest!.mains.map((c) => c.label)).toEqual(['模板一组']));
    expect(readScopedCombos('phone', 'SA').country.some((c) => c.label === '模板一直达看板')).toBe(true);
  });

  it('工作区移除标题和切组按钮，← 返回产品组暂存草稿，取消按钮丢弃本组未存改动；0 组 startCreate 直入新建工作区', async () => {
    const owns = localPhoneSels('SA', true);
    const cmps = localPhoneSels('SA', false);
    let latest: FiltersState | null = null;
    let actions: FiltersActions | null = null;
    function Probe() {
      const ctx = useFilters();
      latest = ctx.state;
      actions = ctx.actions;
      return null;
    }
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <AntdApp>
          <FiltersProvider>
            <SlotUiProvider>
              <Probe />
              <ProductPickerFlyout open={open} onOpenChange={setOpen}>
                <button type="button">产业与产品</button>
              </ProductPickerFlyout>
            </SlotUiProvider>
          </FiltersProvider>
        </AntdApp>
      );
    }
    render(<Harness />);
    await screen.findByTestId('group-card-list');
    act(() => {
      actions!.setMains([
        { id: 'ws-g1', label: '主力一组', main: owns[0], compares: [], auto: false },
        { id: 'ws-g2', label: '主力二组', main: owns[1], compares: [cmps[0]], auto: false },
      ]);
    });
    await waitFor(() => expect(screen.getAllByTestId('group-card')).toHaveLength(2));

    // 进入第 1 组编辑：只保留返回和关闭
    fireEvent.click(within(screen.getAllByTestId('group-card')[0]).getByTestId('group-edit'));
    fireEvent.click(screen.getByRole('radio', { name: '按档位' }));
    await screen.findByTestId('tier-board');
    expect(screen.queryByTestId('picker-title')).toBeNull();
    expect(screen.queryByTestId('picker-ws-group-switcher')).toBeNull();

    // 在第 1 组勾选后返回列表，再进入第 2 组。
    const board = screen.getByTestId('tier-board');
    const uncheckedBox = within(board)
      .getAllByRole('checkbox')
      .find((el) => !(el as HTMLInputElement).checked && el.getAttribute('aria-checked') !== 'true')!;
    fireEvent.click(uncheckedBox);
    const countAfterAddG1 = Number(screen.getByTestId('picker-count').textContent?.match(/已选\s*(\d+)\s*款/)?.[1] ?? 0);
    expect(countAfterAddG1).toBeGreaterThan(1);

    fireEvent.click(screen.getByTestId('picker-back'));
    fireEvent.click(within(screen.getAllByTestId('group-card')[1]).getByTestId('group-edit'));
    fireEvent.click(screen.getByRole('radio', { name: '按档位' }));
    await screen.findByTestId('tier-board');
    expect(screen.queryByTestId('picker-title')).toBeNull();
    expect(screen.getByTestId('picker-count').textContent).toContain('2');

    // 在第 2 组取消勾选 1 款已选产品，然后点「← 返回产品组」：第 2 组与第 1 组的修改双双保留在列表暂存中
    const selectedG2Row = within(screen.getByTestId('tier-board'))
      .getAllByTestId('tier-row')
      .find((r) => r.getAttribute('aria-selected') === 'true')!;
    fireEvent.click(within(selectedG2Row).getByRole('checkbox'));
    expect(screen.getByTestId('picker-count').textContent).toContain('1');
    fireEvent.click(screen.getByTestId('picker-back'));

    await screen.findByTestId('group-card-list');
    const cardsAfterBack = screen.getAllByTestId('group-card');
    expect(within(cardsAfterBack[0]).getAllByTestId('product-group-row').length).toBe(countAfterAddG1);
    expect(within(cardsAfterBack[1]).getAllByTestId('product-group-row').length).toBe(1);

    // 再次进第 2 组勾选新产品，点显式「取消」（picker-ws-cancel）→ 丢弃本次草稿，第 2 组仍保持 1 款
    fireEvent.click(within(cardsAfterBack[1]).getByTestId('group-edit'));
    fireEvent.click(screen.getByRole('radio', { name: '按档位' }));
    await screen.findByTestId('tier-board');
    const uncheckedInG2 = within(screen.getByTestId('tier-board'))
      .getAllByRole('checkbox')
      .find((el) => !(el as HTMLInputElement).checked && el.getAttribute('aria-checked') !== 'true')!;
    fireEvent.click(uncheckedInG2);
    expect(Number(screen.getByTestId('picker-count').textContent?.replace(/\D/g, '') ?? 0)).toBeGreaterThan(1);
    fireEvent.click(screen.getByTestId('picker-ws-cancel'));

    await screen.findByTestId('group-card-list');
    expect(within(screen.getAllByTestId('group-card')[1]).getAllByTestId('product-group-row').length).toBe(1);

    // 0 组空看板时关闭浮窗，再通过 dispatchPickerControl({ open: true, startCreate: true }) 唤起 → 直达「新建产品组」工作区
    act(() => {
      actions!.setMains([]);
      dispatchPickerControl({ open: false });
    });
    await waitFor(() => expect(latest!.mains).toHaveLength(0));
    act(() => {
      dispatchPickerControl({ open: true, startCreate: true });
    });
    expect((await screen.findByTestId('picker-title')).textContent).toBe('新建产品组');
    expect(screen.getByTestId('product-cascade')).toBeTruthy();
  });
});

describe('§3.3 平台切换颜色 SKU 无损重映射、非默认平台 F5 重载保组、旧 seller= 恢复与模板平台提示', () => {
  it('切平台自动将无价颜色 SKU 重映射到目标平台有价同型号同规格代表色，目标平台 0 价型号保留且 F5 重载不丢失', () => {
    // 动态寻找同国双平台下：(1) 同 (modelId, romram) 在平台 A 有颜色 skuA（在 B 无价）且在平台 B 有颜色 skuB；
    // (2) 某型号在平台 A 有价、在平台 B 完全 0 价
    let colorShiftHit: {
      cc: string;
      ind: (typeof dimProduct)[number]['industry'];
      platA: string;
      platB: string;
      modelId: string;
      romram: string;
      skuOnlyOnA: string;
      expectedRepOnB: string;
    } | null = null;

    const countries = [...new Set(dimChannel.map((c) => c.country_code))];
    for (const cc of countries) {
      const plats = [...new Set(dimChannel.filter((c) => c.country_code === cc).map((c) => c.platform))];
      if (plats.length < 2) continue;
      for (const platA of plats) {
        const setA = pricedSkuSetForScope(cc, { platforms: [platA], shopIds: [] });
        if (!setA || setA.size === 0) continue;
        for (const platB of plats) {
          if (platB === platA) continue;
          const setB = pricedSkuSetForScope(cc, { platforms: [platB], shopIds: [] });
          if (!setB || setB.size === 0) continue;
          const rowsInCc = dimProduct.filter((p) => p.countries.includes(cc));
          for (const rowA of rowsInCc) {
            if (!setA.has(rowA.sku_id) || setB.has(rowA.sku_id)) continue;
            const normRom = rowA.romram.replace(/\s+/g, '');
            const sibOnB = rowsInCc.find(
              (p) => p.model_id === rowA.model_id && p.romram.replace(/\s+/g, '') === normRom && setB.has(p.sku_id),
            );
            if (sibOnB) {
              const repB = representativeColorSku(rowA.model_id, rowA.romram, cc, { platforms: [platB], shopIds: [] });
              if (repB && setB.has(repB)) {
                colorShiftHit = {
                  cc,
                  ind: rowA.industry,
                  platA,
                  platB,
                  modelId: rowA.model_id,
                  romram: rowA.romram,
                  skuOnlyOnA: rowA.sku_id,
                  expectedRepOnB: repB,
                };
                break;
              }
            }
          }
          if (colorShiftHit) break;
        }
        if (colorShiftHit) break;
      }
      if (colorShiftHit) break;
    }

    // 找一个在某国平台 A 有价、在非默认平台 B 完全无价的型号用于验证切平台与 F5 重载均不删型号
    let onlyOnDefaultHit: {
      cc: string;
      ind: (typeof dimProduct)[number]['industry'];
      defPlat: string;
      altPlat: string;
      selOnDef: ProductSelection;
    } | null = null;
    for (const cc of countries) {
      const defPlat = defaultPlatformOf(cc);
      const plats = [...new Set(dimChannel.filter((c) => c.country_code === cc).map((c) => c.platform))];
      const altPlat = plats.find((p) => p !== defPlat);
      if (!defPlat || !altPlat) continue;
      const setDef = pricedSkuSetForScope(cc, { platforms: [defPlat], shopIds: [] });
      const setAlt = pricedSkuSetForScope(cc, { platforms: [altPlat], shopIds: [] });
      if (!setDef || !setAlt) continue;
      const row = dimProduct.find(
        (p) =>
          p.countries.includes(cc)
          && setDef.has(p.sku_id)
          && !dimProduct.some((sib) => sib.model_id === p.model_id && sib.countries.includes(cc) && setAlt.has(sib.sku_id)),
      );
      if (row) {
        onlyOnDefaultHit = {
          cc,
          ind: row.industry,
          defPlat,
          altPlat,
          selOnDef: { modelId: row.model_id, romram: row.romram, skuIds: [row.sku_id] },
        };
        break;
      }
    }

    expect(onlyOnDefaultHit).toBeTruthy();

    let stateRef: FiltersState | null = null;
    let actionsRef: FiltersActions | null = null;
    function Probe() {
      const ctx = useFilters();
      stateRef = ctx.state;
      actionsRef = ctx.actions;
      return null;
    }

    if (colorShiftHit) {
      window.history.replaceState(null, '', `/?p=dashboard&c=${colorShiftHit.cc}&i=${colorShiftHit.ind}`);
      const rColor = render(
        <PageProvider>
          <FiltersProvider>
            <Probe />
          </FiltersProvider>
        </PageProvider>,
      );
      act(() => {
        actionsRef!.set({
          platform: { platforms: [colorShiftHit!.platA], shopIds: [], seller: null },
          mains: [
            {
              id: 'color-shift-card',
              main: { modelId: colorShiftHit!.modelId, romram: colorShiftHit!.romram, skuIds: [colorShiftHit!.skuOnlyOnA] },
              compares: [],
              auto: false,
            },
          ],
        });
      });
      expect(stateRef!.mains[0]?.main?.skuIds).toEqual([colorShiftHit.skuOnlyOnA]);

      // 切换到 platB：当前颜色 SKU 无价，同 (modelId, romram) 自动映射到 platB 代表颜色 SKU
      act(() => {
        actionsRef!.set({ platform: { platforms: [colorShiftHit!.platB], shopIds: [], seller: null } });
      });
      expect(stateRef!.mains[0]?.main?.modelId).toBe(colorShiftHit.modelId);
      expect(stateRef!.mains[0]?.main?.skuIds).toEqual([colorShiftHit.expectedRepOnB]);
      rColor.unmount();
    }

    // 验证非默认平台（如 Jarir / Noon）下：仅默认平台在售的型号切平台不丢，按 F5 重载后依然完好保留在 state.mains
    localStorage.clear();
    sessionStorage.clear();
    const h = onlyOnDefaultHit!;
    window.history.replaceState(null, '', `/?p=dashboard&c=${h.cc}&i=${h.ind}`);
    const firstMount = render(
      <PageProvider>
        <FiltersProvider>
          <Probe />
        </FiltersProvider>
      </PageProvider>,
    );
    act(() => {
      actionsRef!.setMains([{ id: 'keep-on-alt', main: h.selOnDef, compares: [], auto: false }]);
    });
    act(() => {
      actionsRef!.set({ platform: { platforms: [h.altPlat], shopIds: [], seller: null } });
    });
    expect(stateRef!.mains).toHaveLength(1);
    expect(stateRef!.mains[0].main?.modelId).toBe(h.selOnDef.modelId);
    firstMount.unmount();

    // 模拟在非默认平台 URL + localStorage 下直接 F5 刷新重挂载
    const reloadMount = render(
      <PageProvider>
        <FiltersProvider>
          <Probe />
        </FiltersProvider>
      </PageProvider>,
    );
    expect(stateRef!.platform?.platforms).toEqual([h.altPlat]);
    expect(stateRef!.mains).toHaveLength(1);
    expect(stateRef!.mains[0].main?.modelId).toBe(h.selOnDef.modelId);
    reloadMount.unmount();
  });

  it('PlatformSelect 旧 shop/seller/多平台口径提供一键「恢复平台口径」；TemplateRow 精准区分平台无数据与国家无数据', async () => {
    const cc = 'RU';
    const ruChannels = dimChannel.filter((c) => c.country_code === cc);
    const shopCh = ruChannels[0];
    const defPlat = defaultPlatformOf(cc);

    let stateRef: FiltersState | null = null;
    let actionsRef: FiltersActions | null = null;
    function Probe() {
      const ctx = useFilters();
      stateRef = ctx.state;
      actionsRef = ctx.actions;
      return null;
    }

    window.history.replaceState(
      null,
      '',
      `/?p=dashboard&c=${cc}&i=phone&plat=${encodeURIComponent(shopCh.platform)}&shop=${encodeURIComponent(shopCh.channel_id)}&seller=LegacySeller`,
    );
    render(
      <AntdApp>
        <PageProvider>
          <FiltersProvider>
            <ChartContentProvider>
              <SlotUiProvider>
                <Probe />
                <PlatformSelect />
              </SlotUiProvider>
            </ChartContentProvider>
          </FiltersProvider>
        </PageProvider>
      </AntdApp>,
    );
    expect(stateRef!.platform?.shopIds).toEqual([shopCh.channel_id]);
    const clearBtn = await screen.findByTestId('platform-clear-legacy');
    fireEvent.click(clearBtn);

    if (shopCh.platform === defPlat) {
      expect(stateRef!.platform).toBeNull();
    } else {
      expect(stateRef!.platform).toEqual({ platforms: [shopCh.platform], shopIds: [], seller: null });
    }
    expect(screen.queryByTestId('platform-clear-legacy')).toBeNull();
    cleanup();

    // TemplateRow：在某国某平台 0 数据、但该国其他平台有数据时，明确提示「当前所选平台暂无该模板数据（切换平台可查看）」及部分跳过平台提示
    let platGap: {
      cc: string;
      ind: (typeof dimProduct)[number]['industry'];
      activePlat: PlatformSelection;
      absentOnPlatSel: ProductSelection;
      presentOnPlatSel: ProductSelection;
    } | null = null;
    for (const ch of dimChannel) {
      const plat: PlatformSelection = { platforms: [ch.platform], shopIds: [], seller: null };
      const priced = pricedSkuSetForScope(ch.country_code, plat);
      if (!priced || priced.size === 0) continue;
      const absent = dimProduct.find(
        (p) =>
          p.countries.includes(ch.country_code)
          && !dimProduct.some((sib) => sib.model_id === p.model_id && sib.countries.includes(ch.country_code) && priced.has(sib.sku_id)),
      );
      const present = absent
        ? dimProduct.find(
            (p) => p.industry === absent.industry && p.countries.includes(ch.country_code) && priced.has(p.sku_id) && p.model_id !== absent.model_id,
          )
        : undefined;
      if (absent && present) {
        platGap = {
          cc: ch.country_code,
          ind: absent.industry,
          activePlat: plat,
          absentOnPlatSel: { modelId: absent.model_id, romram: absent.romram, skuIds: [absent.sku_id] },
          presentOnPlatSel: { modelId: present.model_id, romram: present.romram, skuIds: [present.sku_id] },
        };
        break;
      }
    }
    expect(platGap).toBeTruthy();

    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, '', `/?p=dashboard&c=${platGap!.cc}&i=${platGap!.ind}`);
    saveScopedCombo({
      industry: platGap!.ind,
      countryCode: platGap!.cc,
      scope: 'public',
      label: '仅他平台在售模板',
      cards: [{ id: 'po-1', main: platGap!.absentOnPlatSel, compares: [], auto: false }],
    });
    saveScopedCombo({
      industry: platGap!.ind,
      countryCode: platGap!.cc,
      scope: 'public',
      label: '平台部分在售模板',
      cards: [{ id: 'po-2', main: platGap!.presentOnPlatSel, compares: [platGap!.absentOnPlatSel], auto: false }],
    });

    render(
      <AntdApp>
        <PageProvider>
          <FiltersProvider>
            <SlotUiProvider>
              <Probe />
              <ProductPickerFlyout open onOpenChange={() => undefined}>
                <button type="button">产业与产品</button>
              </ProductPickerFlyout>
            </SlotUiProvider>
          </FiltersProvider>
        </PageProvider>
      </AntdApp>,
    );
    await screen.findByTestId('group-card-list');
    act(() => {
      actionsRef!.set({ platform: platGap!.activePlat, mains: [] });
    });

    fireEvent.click(screen.getByTestId('picker-template-toggle'));
    await waitFor(() => {
      const chips = screen.getAllByTestId('template-chip');
      const unavailChip = chips.find((el) => el.textContent?.includes('仅他平台在售模板'));
      expect(unavailChip?.getAttribute('data-unavailable-reason')).toBe('platform');
      expect(unavailChip?.getAttribute('title')).toBe('当前所选平台暂无该模板数据（切换平台可查看）');
    });

    fireEvent.click(screen.getByLabelText('加入模板 平台部分在售模板'));
    expect(await screen.findByText(/已跳过 1 款当前平台无数据产品/)).toBeTruthy();
  });
});

describe('§3.4.2 & §3.5 DisplayBasisSwitch 直退 sub=platforms 与 TimeBox 回到最新自适应窗口', () => {
  it('处于 ?view=columns&sub=platforms 时，点击 DisplayBasisSwitch 任一视图档均立即清除 sub=platforms 并落入对应视图', () => {
    window.history.replaceState(null, '', '/?p=dashboard&c=RU&i=phone&view=columns&sub=platforms');
    let subviewRef = '';
    let viewModeRef = '';
    let mergeRef = false;
    function Probe() {
      subviewRef = useChartContent().priceSubview;
      viewModeRef = useFilters().state.viewMode;
      mergeRef = useSlotUi().mergeView;
      return null;
    }

    render(
      <PageProvider>
        <FiltersProvider>
          <ChartContentProvider>
            <SlotUiProvider>
              <Probe />
              <DisplayBasisSwitch />
            </SlotUiProvider>
          </ChartContentProvider>
        </FiltersProvider>
      </PageProvider>,
    );

    expect(subviewRef).toBe('platforms');
    expect(viewModeRef).toBe('columns');

    // 直接点击当前底层同名的「品牌组」也必须退出 sub=platforms！
    const brandRadio = within(
      within(screen.getByTestId('display-basis-switch')).getByText('品牌组').closest('.ant-segmented-item') as HTMLElement,
    ).getByRole('radio');
    fireEvent.click(brandRadio);

    expect(subviewRef).toBe('products');
    expect(viewModeRef).toBe('columns');
    expect(mergeRef).toBe(false);
    expect(new URLSearchParams(window.location.search).get('sub')).toBeNull();
  });

  it('TimeBox 手动锁定后点「回到最新」，关闭日历时旧日期不会覆盖最新近段窗口', () => {
    const buckets = enumerateBuckets('week', ...dataBucketRange('week'));
    const earlyStart = buckets[0].id;
    const earlyEnd = buckets[Math.min(4, buckets.length - 1)].id;
    window.history.replaceState(null, '', `/?p=dashboard&c=RU&i=phone&g=week&rs=${earlyStart}&re=${earlyEnd}`);

    let stateRef: FiltersState | null = null;
    function Probe() {
      stateRef = useFilters().state;
      return null;
    }

    const view = render(
      <PageProvider>
        <FiltersProvider>
          <Probe />
          <TimeBox />
        </FiltersProvider>
      </PageProvider>,
    );

    expect(stateRef!.adaptive).toBe(false);
    expect(stateRef!.rangeEnd).toBe(earlyEnd);
    // 外置 inline 重置按钮已移除（2026-12-14 Eason：不占筛选条横向空间，回到最新收在下拉弹层内）
    expect(screen.queryByTestId('timebox-inline-reset')).toBeNull();

    // 打开 TimeBox 下拉面板，点击弹层顶栏「回到最新」
    const input = view.container.querySelector<HTMLInputElement>('.xbrush-range-picker input')!;
    // 浏览器按下输入框时先聚焦。只发 click 会漏掉 rc-picker 关闭时的再次提交。
    fireEvent.pointerDown(input);
    act(() => input.focus());
    fireEvent.click(input);
    const resetBtn = screen.getByTestId('timebox-reset-adaptive');
    expect(resetBtn.textContent).toContain('回到最新');
    fireEvent.click(resetBtn);

    const ruCov = scopeBucketCoverageOf('RU', 'phone', 'week', buckets);
    const covEndIdx = ruCov ? buckets.findIndex((b) => b.id === ruCov.toId) : -1;
    const expectedEndIdx = covEndIdx >= 0 ? covEndIdx : buckets.length - 1;
    const expectedStartIdx = Math.max(0, expectedEndIdx - (defaultTailBuckets('week') - 1));
    expect(stateRef!.adaptive).toBe(true);
    expect(stateRef!.rangeEnd).toBe(buckets[expectedEndIdx].id);
    expect(stateRef!.rangeStart).toBe(buckets[expectedStartIdx].id);
    expect(new URLSearchParams(window.location.search).get('ad')).toBe('1');
    expect(screen.queryByTestId('timebox-inline-reset')).toBeNull();
  });
});
