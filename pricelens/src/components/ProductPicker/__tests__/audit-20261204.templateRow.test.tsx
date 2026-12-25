// ============================================================
// 2026-12-04 审计修复 D-25 / D-27 / D-28 / D-29 / D-31 · 模板相关（真实组件 + 真实存储）：
//  · D-28：列表态点「存为模板」保存成功，同一屏上方的模板行里没有新 chip（模板行是本地 state、只在换产业时重读）。
//  · D-27：模板按内容签名去重、不按名字，可以存出两个同名模板；模板行用模板名做 React key → key 重复。
//  · D-29：模板上限 8，存第 9 个时最旧的一个被静默淘汰，没有提示也没有确认。
//  · D-31：①模板主品在当前国家没有数据时，提示「模板内产品均已在当前选择中」（原因说错）；
//          ②合并项的对比全部无效时仍记一条「已加入模板」撤销条（实际什么都没写）。
//  · D-25：选品浮窗用 antd 静态 message（项目自己禁用的用法，App.tsx 注释写明页面改用 App.useApp()）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp, message as staticMessage } from 'antd';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersState, MainProduct, ProductSelection } from '../../../state/filtersTypes';
import { selKey } from '../../../state/mainSelection';
import { dimProduct } from '../../../data';
import { TEMPLATE_CAP, type StoredCombo } from '../combos';
import ProductPickerFlyout from '../ProductPickerModal';
import { SlotUiProvider } from '../slotUi';
import { LPL } from '../../../state/lplKeys';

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
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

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

const storedCombos = (): StoredCombo[] => JSON.parse(localStorage.getItem(LPL.uiMainCombos) ?? '[]') as StoredCombo[];
const selOfRow = (p: (typeof dimProduct)[number]): ProductSelection => ({ modelId: p.sku_id.split('__')[0], romram: p.romram, skuIds: [] });
const templateOf = (label: string, p: (typeof dimProduct)[number], scope: 'country' | 'public' = 'country'): StoredCombo => ({
  label,
  industry: latest!.industry,
  scope,
  ...(scope === 'country' ? { countryCode: latest!.countryCode } : {}),
  cards: [{ id: `tpl-${label}`, main: selOfRow(p), compares: [] }],
});
/** 当前国家没有数据的产品（主品在当前国家不可用） */
const rowAbsentInCountry = () => {
  const { countryCode, industry } = latest!;
  return dimProduct.find((p) => p.industry === industry && !p.countries.includes(countryCode) && p.romram !== '—')
    ?? dimProduct.find((p) => !p.countries.includes(countryCode) && p.romram !== '—')!;
};
const rowInCountry = (except: Set<string>) => dimProduct.find((p) => p.countries.includes(latest!.countryCode) && p.industry === latest!.industry && p.romram !== '—' && !except.has(`${p.sku_id.split('__')[0]}|${p.romram.replace(/\s+/g, '')}`))!;

const openList = async (): Promise<void> => {
  await screen.findByTestId('group-card-list');
  fireEvent.click(screen.getByTestId('picker-template-toggle'));
};
/** 点第一张产品组卡的「存为模板」→ 弹窗里输入名称 */
const openSaveDialog = async (name: string): Promise<HTMLElement> => {
  fireEvent.click(screen.getAllByTestId('group-save-template')[0]);
  const input = await screen.findByPlaceholderText('模板名称');
  fireEvent.change(input, { target: { value: name } });
  return input;
};
const clickSave = (): void => {
  fireEvent.click(screen.getByRole('button', { name: /保\s*存/ }));
};
const templateLabels = (): string[] => within(screen.getByTestId('template-row')).queryAllByRole('button').map((b) => b.getAttribute('aria-label') ?? '').filter((n) => n.startsWith('加入模板 ')).map((n) => n.slice('加入模板 '.length));
const saveButton = (): HTMLButtonElement => screen.getByRole('button', { name: /保\s*存/ }) as HTMLButtonElement;

describe('D-28 ·「存为模板」后模板行立即刷新', () => {
  it('列表态保存成功 → 同一屏的模板行立刻出现新 chip（此前要关掉浮窗重开才有）', async () => {
    mountFlyout();
    await openList();
    expect(screen.getAllByText('暂无').length).toBeGreaterThanOrEqual(2);

    await openSaveDialog('模板甲');
    clickSave();

    expect(await screen.findByText('已存为模板「模板甲」')).toBeTruthy();
    expect(templateLabels()).toEqual(['模板甲']);
    expect(storedCombos().map((c) => c.label)).toEqual(['模板甲']);
    expect(storedCombos()[0].scope).toBe('country');
  });
});

describe('D-27 · 同名模板', () => {
  it('存量数据里已有两个同名模板：跨层级同名渲染不出现重复 key 告警，同层级重复同名读取时自动去重', async () => {
    mountFlyout();
    await openList();
    const used = new Set([selKey(latest!.mains[0].main!)]);
    const a = rowInCountry(used); used.add(`${a.sku_id.split('__')[0]}|${a.romram.replace(/\s+/g, '')}`);
    const b = rowInCountry(used); used.add(`${b.sku_id.split('__')[0]}|${b.romram.replace(/\s+/g, '')}`);
    const c = rowInCountry(used);
    localStorage.setItem(
      LPL.uiMainCombos,
      JSON.stringify([templateOf('重名', a, 'country'), templateOf('重名', c, 'country'), templateOf('重名', b, 'public')]),
    );
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    cleanup();
    latest = null;
    mountFlyout();
    await openList();

    expect(templateLabels()).toEqual(['重名', '重名']);
    const dup = err.mock.calls.filter((args) => args.some((a) => typeof a === 'string' && a.includes('same key')));
    expect(dup).toHaveLength(0);
  });

  it('保存与别的模板同名的模板：输入框下就地提示、保存禁用、回车不提交；换个名字即可保存', async () => {
    mountFlyout();
    await openList();
    const other = rowInCountry(new Set([selKey(latest!.mains[0].main!)]));
    localStorage.setItem(LPL.uiMainCombos, JSON.stringify([templateOf('已有模板', other)]));
    cleanup();
    latest = null;
    mountFlyout();
    await openList();
    await screen.findByLabelText('加入模板 已有模板');

    // 同层级重名拦截：本国已有同名模板「已有模板」
    const input = (await openSaveDialog('已有模板')) as HTMLInputElement;
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('本国已有同名模板「已有模板」，请换个名称');
    expect(saveButton().disabled).toBe(true);
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13 });
    expect(storedCombos().map((c) => c.label)).toEqual(['已有模板']);
    expect(screen.getByPlaceholderText('模板名称')).toBeTruthy();

    fireEvent.change(input, { target: { value: '另一个名字' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(saveButton().disabled).toBe(false);
    clickSave();

    expect(await screen.findByText('已存为模板「另一个名字」')).toBeTruthy();
    expect(templateLabels()).toEqual(['另一个名字', '已有模板']);
  });

  it('更新已有模板（内容相同）时用回自己的原名不算重名', async () => {
    mountFlyout();
    await openList();
    const main = latest!.mains[0].main!;
    const same: StoredCombo = { label: '同名自查', industry: latest!.industry, cards: [{ id: 'tpl-same', main: { ...main }, compares: [] }] };
    localStorage.setItem(LPL.uiMainCombos, JSON.stringify([same]));
    cleanup();
    latest = null;
    mountFlyout();
    await openList();

    // 默认名就是该模板的原名（内容签名相同 → 走更新）：不应出现重名提示
    await openSaveDialog('同名自查');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(saveButton().disabled).toBe(false);
    clickSave();
    expect(await screen.findByText('已更新模板「同名自查」')).toBeTruthy();
    expect(storedCombos().map((c) => c.label)).toEqual(['同名自查']);
  });

  it('M2 原地编辑入口：点芯片 ✎ 进入原地编辑条，可改名覆盖并保留直接删除', async () => {
    mountFlyout();
    await openList();
    const used = new Set([selKey(latest!.mains[0].main!)]);
    const a = rowInCountry(used); used.add(`${a.sku_id.split('__')[0]}|${a.romram.replace(/\s+/g, '')}`);
    const b = rowInCountry(used);
    localStorage.setItem(LPL.uiMainCombos, JSON.stringify([templateOf('模板甲', a), templateOf('模板乙', b)]));
    cleanup();
    latest = null;
    mountFlyout();
    await openList();

    expect(templateLabels()).toEqual(['模板甲', '模板乙']);
    // 点 ✎ 进入 M2 原地编辑条并改名保存
    fireEvent.click(screen.getByLabelText('编辑模板 模板甲'));
    const editInput = (await screen.findByTestId('template-edit-name')) as HTMLInputElement;
    fireEvent.change(editInput, { target: { value: '模板甲改' } });
    fireEvent.click(screen.getByTestId('template-edit-save'));
    await waitFor(() => expect(storedCombos().map((c) => c.label)).toEqual(['模板甲改', '模板乙']));

    fireEvent.click(screen.getByLabelText('删除模板 模板甲改'));
    fireEvent.click(await screen.findByRole('button', { name: /^删\s*除$/ }));
    await waitFor(() => expect(storedCombos().map((c) => c.label)).toEqual(['模板乙']));
  });
});

describe('模板名称编辑的 IME 与取消边界', () => {
  it('保存弹窗：IME/229 不保存也不关闭，普通 Enter 只保存一次', async () => {
    mountFlyout();
    await openList();
    const input = await openSaveDialog('输入法模板');
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: true });
    fireEvent.keyUp(input, { key: 'Enter', code: 'Enter', keyCode: 13 });
    expect(storedCombos()).toEqual([]);
    expect(screen.queryByPlaceholderText('模板名称')).not.toBeNull();
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: false });
    fireEvent.keyUp(input, { key: 'Enter', code: 'Enter', keyCode: 229 });
    expect(storedCombos()).toEqual([]);
    expect(screen.queryByPlaceholderText('模板名称')).not.toBeNull();
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: false });
    fireEvent.keyUp(input, { key: 'Enter', code: 'Enter', keyCode: 13 });
    await waitFor(() => expect(storedCombos().map((c) => c.label)).toEqual(['输入法模板']));
    expect(screen.queryByPlaceholderText('模板名称')).toBeNull();
  });

  it('原地编辑条：IME/229 不保存或关闭，Esc 零保存，普通 Enter+blur 只保存一次', async () => {
    mountFlyout();
    await openList();
    const other = rowInCountry(new Set([selKey(latest!.mains[0].main!)]));
    localStorage.setItem(LPL.uiMainCombos, JSON.stringify([templateOf('原模板名', other)]));
    cleanup();
    latest = null;
    mountFlyout();
    await openList();
    fireEvent.click(screen.getByLabelText('编辑模板 原模板名'));
    const input = (await screen.findByTestId('template-edit-name')) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '组合中的名字' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: true });
    expect(storedCombos().map((c) => c.label)).toEqual(['原模板名']);
    expect(screen.queryByTestId('template-edit-banner')).not.toBeNull();
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: false });
    expect(storedCombos().map((c) => c.label)).toEqual(['原模板名']);
    expect(screen.queryByTestId('template-edit-banner')).not.toBeNull();
    fireEvent.keyDown(input, { key: 'Escape', code: 'Escape' });
    fireEvent.blur(input);
    expect(storedCombos().map((c) => c.label)).toEqual(['原模板名']);
    expect(screen.queryByTestId('template-edit-banner')).toBeNull();

    fireEvent.click(screen.getByLabelText('编辑模板 原模板名'));
    const normal = (await screen.findByTestId('template-edit-name')) as HTMLInputElement;
    fireEvent.change(normal, { target: { value: '普通回车名' } });
    fireEvent.keyDown(normal, { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: false });
    fireEvent.blur(normal);
    await waitFor(() => expect(storedCombos().map((c) => c.label)).toEqual(['普通回车名']));
    expect(storedCombos()).toHaveLength(1);
  });
});

describe('D-29 · 单层级上限 10 个严格阻断', () => {
  it('本国模板存满 10 个后阻止继续保存（不静默淘汰最旧），切换至公共层级即可保存', async () => {
    mountFlyout();
    await openList();
    const used = new Set<string>([selKey(latest!.mains[0].main!)]);
    const seeds: StoredCombo[] = [];
    for (let i = 0; i < TEMPLATE_CAP; i += 1) {
      const row = rowInCountry(used);
      used.add(`${row.sku_id.split('__')[0]}|${row.romram.replace(/\s+/g, '')}`);
      seeds.push(templateOf(`模板${i + 1}`, row, 'country'));
    }
    localStorage.setItem(LPL.uiMainCombos, JSON.stringify(seeds));
    cleanup();
    latest = null;
    mountFlyout();
    await openList();

    await openSaveDialog('新模板');
    expect(await screen.findByTestId('save-template-cap-alert')).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    expect(storedCombos().length).toBe(TEMPLATE_CAP);

    // 切到「公共」层级（0/10）后即可保存
    fireEvent.click(screen.getByTestId('save-template-scope-public'));
    expect(screen.queryByTestId('save-template-cap-alert')).toBeNull();
    expect(saveButton().disabled).toBe(false);
    clickSave();

    await waitFor(() => expect(storedCombos().length).toBe(TEMPLATE_CAP + 1));
    const saved = storedCombos().find((c) => c.label === '新模板');
    expect(saved?.scope).toBe('public');
  });
});

describe('D-31 · 套用模板的提示与撤销', () => {
  it('模板主品在当前国家没有数据：模板芯片自动弱化禁用，不写入选品、不记撤销', async () => {
    mountFlyout();
    await openList();
    const before: MainProduct[] = JSON.parse(JSON.stringify(latest!.mains)) as MainProduct[];
    localStorage.setItem(LPL.uiMainCombos, JSON.stringify([templateOf('异国产品', rowAbsentInCountry())]));
    cleanup();
    latest = null;
    mountFlyout();
    await openList();

    const btn = (await screen.findByLabelText('加入模板 异国产品')) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.closest('[data-testid="template-chip"]')?.getAttribute('data-unavailable')).toBe('1');
    fireEvent.click(btn);
    expect(latest!.mains).toEqual(before);
    expect(screen.queryByTestId('mains-undo')).toBeNull();
  });

  it('主品已在、要合并的对比在当前国家都不可用：什么都不写，也就不记撤销条', async () => {
    mountFlyout();
    await openList();
    const main = latest!.mains[0].main!;
    const tpl: StoredCombo = {
      label: '只带异国对比',
      industry: latest!.industry,
      cards: [{ id: 'tpl-merge', main: { ...main }, compares: [selOfRow(rowAbsentInCountry())] }],
    };
    const before: MainProduct[] = JSON.parse(JSON.stringify(latest!.mains)) as MainProduct[];
    localStorage.setItem(LPL.uiMainCombos, JSON.stringify([tpl]));
    cleanup();
    latest = null;
    mountFlyout();
    await openList();

    fireEvent.click(await screen.findByLabelText('加入模板 只带异国对比'));

    await screen.findByText('模板内有产品在当前国家没有数据，未加入');
    expect(latest!.mains).toEqual(before);
    // 修复前：记了一条「已加入模板」撤销条
    expect(screen.queryByTestId('mains-undo')).toBeNull();
    expect(screen.queryByText(/已加入模板/)).toBeNull();
  });

  it('确有写入时先写暂存（不弹底栏通用撤销条），点「应用」才写入全局', async () => {
    mountFlyout();
    await openList();
    const fresh = rowInCountry(new Set(latest!.mains.flatMap((c) => [c.main, ...c.compares]).filter((s): s is ProductSelection => s != null).map(selKey)));
    localStorage.setItem(LPL.uiMainCombos, JSON.stringify([templateOf('新产品', fresh)]));
    cleanup();
    latest = null;
    mountFlyout();
    await openList();
    const before = latest!.mains.length;

    fireEvent.click(await screen.findByLabelText('加入模板 新产品'));

    await waitFor(() => expect(screen.getAllByTestId('group-card')).toHaveLength(before + 1));
    expect(latest!.mains.length).toBe(before); // 未点应用前保持暂存
    expect(screen.queryByTestId('mains-undo')).toBeNull();

    fireEvent.click(screen.getByTestId('picker-list-apply'));
    await waitFor(() => expect(latest!.mains.length).toBe(before + 1));
  });
});

describe('D-25 · 不再用 antd 静态 message', () => {
  it('选品浮窗里的提示走 App.useApp()：静态 message.info / success 不被调用', async () => {
    const info = vi.spyOn(staticMessage, 'info');
    const success = vi.spyOn(staticMessage, 'success');
    mountFlyout();
    await openList();
    const main = latest!.mains[0].main!;
    const partialTpl: StoredCombo = {
      label: '只带异国对比',
      industry: latest!.industry,
      cards: [{ id: 'tpl-msg', main: { ...main }, compares: [selOfRow(rowAbsentInCountry())] }],
    };
    localStorage.setItem(LPL.uiMainCombos, JSON.stringify([partialTpl]));
    cleanup();
    latest = null;
    mountFlyout();
    await openList();
    fireEvent.click(await screen.findByLabelText('加入模板 只带异国对比'));
    await screen.findByText('模板内有产品在当前国家没有数据，未加入');

    await openSaveDialog('模板甲');
    clickSave();
    await screen.findByText(/已(?:存为|更新)模板「模板甲」/);

    expect(info).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
  });
});
