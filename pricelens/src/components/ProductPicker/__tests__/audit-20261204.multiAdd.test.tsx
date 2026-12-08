// ============================================================
// 2026-12-04 审计修复 D-20 / D-21 · 多选添加产品组（真实选品浮窗 + 真实数据）：
//  · D-20：依次勾 A、B。A 带出的是模板竞品，B 成为当前主品后，草稿是从 A 的草稿演变的
//    （withDraftMain 只删「等于新主品 / 在新主品矩阵内 / 价格项」三类），模板竞品没有来源登记、
//    被当成手动项留下；点「添加」后 B 这一组写入了 A 的竞品。取消勾选当前主品、递补上来的
//    主品接手被取消者的竞品，是同一个洞。
//  · D-21：对当前主品点「按价格相近」→ 小框（预览）立刻列出竞品，但只改了预览用的集合、
//    草稿没变；点「添加」后这一组没有竞品。
//  · 同处顺带（报告未列，读代码时发现）：多选里给已勾主品换配置只改草稿、不改勾选清单，
//    添加出来的组仍是旧配置——换配置等于没换。
// 期望（DESIGN.md）：每个主品各成一组，竞品自动带出（模板 > 对标矩阵；点过「按价格相近」的走价格相近）；
// 右侧「将带出」小框 = 写入结果。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersState, MainProduct, ProductSelection } from '../../../state/filtersTypes';
import { selKey } from '../../../state/mainSelection';
import { groupsFromBenchmark } from '../../../state/benchmark';
import { buildProductTree, configTextOf, ownBrand } from '../../ProductCascader/tree';
import ProductPickerFlyout from '../ProductPickerModal';
import { SlotUiProvider } from '../slotUi';
import { LPL } from '../../../state/lplKeys';

const CC = 'RU';
const INDUSTRY = 'phone';

const installStorage = (): void => {
  const w = window as unknown as { localStorage?: Storage };
  if (w.localStorage && typeof w.localStorage.setItem === 'function' && (() => { try { w.localStorage.setItem('__probe', '1'); w.localStorage.removeItem('__probe'); return true; } catch { return false; } })()) return;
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
  Object.defineProperty(w, 'localStorage', { configurable: true, value: shim });
};

beforeEach(() => {
  installStorage();
  window.history.replaceState(null, '', '/?p=dashboard');
  sessionStorage.clear();
  try {
    localStorage.clear();
  } catch {
    /* ignore */
  }
});
afterEach(cleanup);

let latest: FiltersState | null = null;
function Probe(): null {
  latest = useFilters().state;
  return null;
}
const mountFlyout = () =>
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

// ---- 夹具：RU 手机的真实产品树 ----
type Model = ReturnType<typeof buildProductTree>[number]['series'][number]['models'][number];
const selOf = (m: Model, romram = m.romrams[0].romram): ProductSelection => ({ modelId: m.modelId, romram, skuIds: [] });
const allModels = buildProductTree(INDUSTRY, CC).flatMap((b) => b.series.flatMap((s) => s.models));
const ownModels = allModels.filter((m) => m.brand === ownBrand() && m.romrams.length > 0);
/** 该型号各个配置在对标矩阵里会带出的竞品键（并集）——给夹具挑「不会被矩阵带出」的竞品用 */
const matrixKeysOf = (m: Model): Set<string> =>
  new Set(m.romrams.flatMap((r) => groupsFromBenchmark([selOf(m, r.romram)], CC).map(selKey)));
const keysOf = (cards: ProductSelection[]): string[] => cards.map(selKey).sort();

const A = ownModels[0];
const B = ownModels[1];
/** 给 A 的模板配两个竞品：不在 B 的任何配置的对标矩阵里，保证「B 组里出现它们」只可能是串组 */
const matrixB = matrixKeysOf(B);
const templateComps: ProductSelection[] = allModels
  .filter((m) => m.brand !== ownBrand() && m.modelId !== A.modelId && m.romrams.length > 0)
  .map((m) => selOf(m))
  .filter((s) => !matrixB.has(selKey(s)))
  .slice(0, 2);

const seedTemplateForA = (): void => {
  // 看板默认展示的是哪个配置事先不确定：A 的每个配置各放一张卡，带出的竞品相同
  localStorage.setItem(
    LPL.uiMainCombos,
    JSON.stringify([
      {
        label: 'A 的模板',
        industry: INDUSTRY,
        cards: A.romrams.map((r) => ({ id: `tpl-${r.key}`, main: selOf(A, r.romram), compares: templateComps })),
      },
    ]),
  );
};

// ---- 操作 ----
const openMulti = async (): Promise<{ trail: HTMLElement; mainCol: HTMLElement }> => {
  fireEvent.click(screen.getByTestId('picker-add-group-multi'));
  const board = await screen.findByTestId('tier-board');
  return { trail: within(board).getByTestId('tier-trail-col'), mainCol: within(board).getAllByTestId('tier-col')[0] };
};
const check = (mainCol: HTMLElement, name: string): void => {
  fireEvent.click(within(mainCol).getByRole('checkbox', { name: `主品 ${name}` }));
};
/** 点「添加」进暂存 → 点列表底栏「应用」才正式写入 → 返回新建的各组（按勾选顺序） */
const applyAll = async (added: number): Promise<MainProduct[]> => {
  const before = latest!.mains.length;
  fireEvent.click(screen.getByTestId('picker-apply'));
  await screen.findByTestId('group-card-list');
  expect(latest!.mains.length).toBe(before);
  fireEvent.click(screen.getByTestId('picker-list-apply'));
  await waitFor(() => {
    if (latest!.mains.length !== before + added) throw new Error(`没有新建 ${added} 个产品组`);
  });
  return latest!.mains.slice(before);
};
const lastBox = (trail: HTMLElement): HTMLElement => {
  const boxes = within(trail).getAllByTestId('multi-trail-box');
  return boxes[boxes.length - 1];
};

describe('D-20 · 多选添加：每个主品的组只带自己的竞品', () => {
  it('A 带出模板竞品 → 再勾 B → 添加：B 的组 = B 自己的对标矩阵，不含 A 的模板竞品', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');
    expect(ownModels.length).toBeGreaterThan(1); // 前置：有两个以上我司型号
    expect(templateComps).toHaveLength(2); // 前置：挑得到两个不在 B 矩阵里的竞品
    seedTemplateForA();

    const { trail, mainCol } = await openMulti();
    check(mainCol, A.label);
    expect(within(trail).getAllByTestId('multi-trail-comp')).toHaveLength(2); // 前置：A 按模板带出 2 个竞品
    check(mainCol, B.label);
    expect(within(trail).getAllByTestId('multi-trail-box')).toHaveLength(2);

    const groups = await applyAll(2);
    expect(groups[0].main!.modelId).toBe(A.modelId);
    expect(groups[1].main!.modelId).toBe(B.modelId);
    expect(keysOf(groups[0].compares)).toEqual(keysOf(templateComps));
    // 修复前：B 的组 = A 的模板竞品 + B 的矩阵
    expect(keysOf(groups[1].compares)).toEqual(keysOf(groupsFromBenchmark([groups[1].main!], CC)));
    for (const c of templateComps) expect(groups[1].compares.map(selKey)).not.toContain(selKey(c));
  });

  it('先勾 B 再勾 A，取消勾选 A（当前主品）→ 递补的 B 不接手 A 的模板竞品', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');
    expect(templateComps).toHaveLength(2);
    seedTemplateForA();

    const { trail, mainCol } = await openMulti();
    check(mainCol, B.label);
    check(mainCol, A.label);
    check(mainCol, A.label); // 取消勾选：当前主品是 A，递补 B
    expect(within(trail).getAllByTestId('multi-trail-box')).toHaveLength(1);

    const [groupB] = await applyAll(1);
    expect(groupB.main!.modelId).toBe(B.modelId);
    // 修复前：B 的组只有 A 的模板竞品，B 自己的矩阵项反而被 withDraftMain 删了
    expect(keysOf(groupB.compares)).toEqual(keysOf(groupsFromBenchmark([groupB.main!], CC)));
    for (const c of templateComps) expect(groupB.compares.map(selKey)).not.toContain(selKey(c));
  });
});

describe('D-21 · 对当前主品点「按价格相近」：预览 = 写入结果', () => {
  it('勾一个没有竞品配置的主品，点它小框里的「按价格相近」→ 添加出来的这一组带上价格相近的竞品', async () => {
    // 2026-12-07 手机已全部初始化对标；切到 RU IoT 检验无对标主品的「按价格相近」预览与写入
    window.history.replaceState(null, '', '/?p=dashboard&c=RU&i=iot');
    mountFlyout();
    await screen.findByTestId('group-card-list');
    const { trail, mainCol } = await openMulti();

    // 依次勾尚未在看板里的无对标主品，点它小框里的「按价格相近」直到找到有价格相近推荐的型号
    const iotModels = buildProductTree('iot', CC).flatMap((b) => b.series.flatMap((s) => s.models));
    const existingNames = new Set(
      latest!.mains.map((c) => iotModels.find((m) => m.modelId === c.main?.modelId)?.label ?? '').filter(Boolean),
    );
    let checked = 0;
    let found = false;
    for (const box of within(mainCol).getAllByRole('checkbox')) {
      const labelName = (box.getAttribute('aria-label') ?? '').replace(/^主品\s+/, '');
      if (existingNames.has(labelName)) continue;
      fireEvent.click(box);
      const priceBtn = within(lastBox(trail)).queryByTestId('multi-trail-price');
      if (!priceBtn) {
        fireEvent.click(box); // 已有对标的跳过并取消，保持 netAdded 可控
        continue;
      }
      fireEvent.click(priceBtn);
      try {
        await waitFor(() => {
          if (within(lastBox(trail)).getAllByTestId('multi-trail-comp').length === 0) throw new Error('价格相近没有推荐');
        }, { timeout: 1500 });
        checked += 1;
        found = true;
        break;
      } catch {
        fireEvent.click(within(lastBox(trail)).getByTestId('multi-trail-price'));
        fireEvent.click(box); // 无推荐则取消勾选
      }
    }
    expect(found).toBe(true); // 前置：真实数据里有这样的主品

    const before = latest!.mains.length;
    fireEvent.click(screen.getByTestId('picker-apply'));
    await screen.findByTestId('group-card-list');
    expect(latest!.mains.length).toBe(before);
    fireEvent.click(screen.getByTestId('picker-list-apply'));
    await waitFor(() => expect(latest!.mains.length).toBeGreaterThanOrEqual(before + checked));
    const group = latest!.mains[latest!.mains.length - 1];
    expect(group.compares.length).toBeGreaterThan(0);
    expect(group.compares.every((c) => group.compareSources?.[selKey(c)] === 'tier')).toBe(true); // 来源登记为价格相近
  });
});

describe('多选添加 · 已勾主品换配置（报告未列，同处顺带）', () => {
  it('给已勾主品换一个配置 → 添加出来的组用的是新配置', async () => {
    window.history.replaceState(null, '', '/?p=dashboard&main=own-huawei-mate-x6__12%2B512GB');
    mountFlyout();
    await screen.findByTestId('group-card-list');
    const { mainCol } = await openMulti();

    let checked = 0;
    let chosenText = '';
    for (const box of within(mainCol).getAllByRole('checkbox')) {
      if ((box.getAttribute('aria-label') ?? '').includes('Mate X6')) continue;
      checked += 1;
      fireEvent.click(box);
      const chip = within(mainCol).queryByTestId('tier-board-config-chip');
      if (!chip) continue;
      fireEvent.click(chip);
      const options = await screen.findAllByTestId('tier-board-config-option');
      const target = options.find((o) => !(o as HTMLButtonElement).disabled && o.getAttribute('aria-selected') !== 'true');
      if (!target) continue;
      chosenText = target.querySelectorAll('.tnum')[0].textContent ?? '';
      fireEvent.click(target);
      break;
    }
    expect(chosenText).not.toBe(''); // 前提：真实数据里有带多个有价配置的我司型号

    const groups = await applyAll(checked);
    const group = groups[groups.length - 1];
    // 修复前：只改了草稿，勾选清单里还是旧配置，添加出来的组仍是旧配置
    expect(configTextOf(group.main!.romram) || '默认配置').toBe(chosenText);
  });
});
