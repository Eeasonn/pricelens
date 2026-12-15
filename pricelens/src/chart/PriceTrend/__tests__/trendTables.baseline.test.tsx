// ============================================================
// 价差与明细 · 每个页签可切自己的价差基准（2026-12-02 Eason：价格基准功能要在分列价格明细里体现，
// 每个页签都能切不同基准）+ 前台 → 管理台「价格明细」的轻入口（去处理，只对管理员、不喧宾夺主）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import TrendTables from '../TrendTables';
import type { DetailBucket, TableGroup } from '../tableModel';
import type { Series, SeriesPoint } from '../../../dataModel/types';

const adminState = { admin: true };
vi.mock('../../../access/role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../access/role')>();
  return { ...actual, canAccessAdmin: () => adminState.admin };
});

const mkPoint = (n: number, price: number | null, rrp: number | null): SeriesPoint => ({
  bucketId: `20262${n}`,
  xLabel: `0${n}-15`,
  anchorDate: `2026-0${n}-15`,
  rrp,
  price,
  priceUsd: price,
  priceLocal: price != null ? price * 80 : null,
  rrpUsd: rrp,
  rrpLocal: rrp != null ? rrp * 80 : null,
  missing: price == null,
  offer: null,
  url: 'https://shop.example/x',
  shopName: '店铺',
  channelName: 'DNS',
});
const own: Series = { key: 'own-huawei-pura-90s-pro-max__12+256gb', isOwn: true, brand: 'HUAWEI', label: 'Pura 90s Pro Max 12+256', skuIds: ['s-own'], color: '#c7000b', points: [mkPoint(1, 1000, 1200), mkPoint(2, 1100, null)] };
const cmp: Series = { key: 'cmp-apple-iphone-17-pro__12+256gb', isOwn: false, brand: 'APPLE', label: 'iPhone 17 Pro 12+256', skuIds: ['s-cmp'], color: '#1d1d1f', points: [mkPoint(1, 1200, 1300), mkPoint(2, 1210, 1300)] };
const other: Series = { key: 'cmp-samsung-galaxy-s26__12+256gb', isOwn: false, brand: 'SAMSUNG', label: 'Galaxy S26 12+256', skuIds: ['s-other'], color: '#00c', points: [mkPoint(1, 900, 1000), mkPoint(2, 910, 1000)] };
const buckets: DetailBucket[] = own.points.map((p) => ({ id: p.bucketId, xLabel: p.xLabel, anchorDate: p.anchorDate }));

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

const openSelect = async (combobox: HTMLElement) => {
  fireEvent.mouseDown(combobox.closest('.ant-select-selector') ?? combobox);
  return await screen.findAllByRole('option');
};

describe('TrendTables · 产品价差 / 页签基准 / 合并视图 / offer 增高', () => {
  it('分页签与单组模式恢复产品价差与价差基准切换：切换基准回传 (组 id, 系列 key)，选「无」回传 null', async () => {
    const groups: TableGroup[] = [{ id: 'g1', mainKey: own.key, series: [own, cmp, other] }];
    const onBaselineChange = vi.fn();
    render(<TrendTables groups={groups} buckets={buckets} currency="usd" granularity="week" title="分列价格明细" baselineEditable onBaselineChange={onBaselineChange} />);
    const picker = screen.getByTestId('detail-baseline');
    expect(picker.textContent).toContain('价差基准');
    const table = screen.getByRole('table');
    expect(within(table).getByText('产品价差')).toBeTruthy();
    expect(within(table).getByText('核心信息明细')).toBeTruthy();
    expect(within(table).getByText('基准')).toBeTruthy();
    // 价差区相对当前基准（own）：两行对比（精确核对价差行，不与折扣率混判）
    const diffLabels = within(table).getAllByText('价差');
    expect(diffLabels).toHaveLength(2);
    expect(within(table).getAllByText('类型 · USD')).toHaveLength(2);
    expect(diffLabels[0].closest('[role="row"]')?.textContent).toContain('+20.0%'); // 1200 vs 1000
    expect(diffLabels[1].closest('[role="row"]')?.textContent).toContain('−10.0%'); // 900 vs 1000

    const options = await openSelect(screen.getByRole('combobox', { name: /价差基准/ }));
    expect(options.map((o) => o.textContent)).toEqual(['无（只看价格）', 'Pura 90s Pro Max 12+256', 'iPhone 17 Pro 12+256', 'Galaxy S26 12+256']);
    fireEvent.click(options[2]);
    expect(onBaselineChange).toHaveBeenCalledWith('g1', cmp.key);
    fireEvent.click(options[0]);
    expect(onBaselineChange).toHaveBeenLastCalledWith('g1', null);
  });

  it('基准换人后价差区同步重算；选「无（只看价格）」不渲染产品价差；未传 baselineEditable 时不显示基准选择器', () => {
    const r = render(<TrendTables groups={[{ id: 'g1', mainKey: cmp.key, series: [own, cmp, other] }]} buckets={buckets} currency="usd" granularity="week" title="分列价格明细" baselineEditable onBaselineChange={() => {}} />);
    const table = screen.getByRole('table');
    expect(within(table).getByText('基准').closest('[role="row"]')?.textContent).toContain('iPhone 17 Pro');
    r.rerender(<TrendTables groups={[{ id: 'g1', mainKey: null, series: [own, cmp, other] }]} buckets={buckets} currency="usd" granularity="week" title="分列价格明细" baselineEditable onBaselineChange={() => {}} />);
    expect(within(screen.getByRole('table')).queryByText('产品价差')).toBeNull();
    expect(screen.getByTestId('detail-baseline').textContent).toContain('无（只看价格）');
    r.rerender(<TrendTables groups={[{ id: 'g1', mainKey: own.key, series: [own, cmp] }]} buckets={buckets} currency="usd" granularity="week" />);
    expect(screen.queryByTestId('detail-baseline')).toBeNull();
    expect(within(screen.getByRole('table')).getByText('产品价差')).toBeTruthy();
  });

  it('多组时「分页签」展示产品价差与价差基准，「合并视图」隐藏产品价差与基准选择器并按系列 key 去重平铺', () => {
    const groups: TableGroup[] = [
      { id: 'g1', label: '第一组', mainKey: own.key, series: [own, cmp] },
      { id: 'g2', label: '第二组', mainKey: cmp.key, series: [cmp, other] },
    ];
    render(<TrendTables groups={groups} buckets={buckets} currency="usd" granularity="week" baselineEditable onBaselineChange={vi.fn()} />);
    // 默认分页签：标题「价差与明细」，有 tablist、产品价差与价差基准选择器
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('价差与明细');
    expect(screen.getByRole('tablist')).toBeTruthy();
    expect(screen.getByTestId('detail-baseline')).toBeTruthy();
    const tabTable = screen.getByRole('table');
    expect(within(tabTable).getByText('产品价差')).toBeTruthy();
    expect(within(tabTable).getByText('基准')).toBeTruthy();
    expect(within(tabTable).getAllByText('价差')).toHaveLength(1);

    // 切换至「合并视图」：标题切换「价格明细」，隐藏 tablist / 产品价差 / 基准 / 价差基准选择器，三款产品去重平铺
    const layoutToggle = screen.getByTestId('detail-layout-toggle');
    fireEvent.click(within(layoutToggle).getByText('合并视图'));
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('价格明细');
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByTestId('detail-baseline')).toBeNull();
    const mergedTable = screen.getByRole('table');
    expect(within(mergedTable).queryByText('产品价差')).toBeNull();
    expect(within(mergedTable).queryByText('基准')).toBeNull();
    expect(within(mergedTable).queryByText('价差')).toBeNull();
    expect(within(mergedTable).getAllByText('类型 · USD')).toHaveLength(1);
    const mergedNames = screen.getAllByTestId('detail-prod-name').map((el) => el.textContent);
    expect(mergedNames).toHaveLength(3);
    expect(mergedNames.filter((n) => n?.includes('iPhone 17 Pro'))).toHaveLength(1);
    expect(mergedNames.some((n) => n?.includes('Galaxy S26'))).toBe(true);

    // 切回「分页签」恢复页签栏、产品价差与价差基准
    fireEvent.click(within(layoutToggle).getByText('分页签'));
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('价差与明细');
    expect(screen.getByRole('tablist')).toBeTruthy();
    expect(screen.getByTestId('detail-baseline')).toBeTruthy();
    expect(within(screen.getByRole('table')).getByText('产品价差')).toBeTruthy();
  });

  it('offer 行按「是否绑赠：/ 分期：/ 促销权益：」换行带冒号分条展示，且行高充足', () => {
    const withOffer: Series = {
      ...own,
      points: [
        {
          ...own.points[0],
          offer: {
            gift: {
              kind: 'gift',
              promoName: '平台促销',
              headline: '组合销售',
              detail: '该上架为组合/套装销售，页面价为套装价',
              endDate: '2026-01-15',
              remainingDays: 0,
            },
            installment: {
              kind: 'installment',
              promoName: '平台促销',
              headline: '12期分期',
              detail: '12期免息，每月 JPY 6,317 起',
              endDate: '2026-01-15',
              remainingDays: 0,
            },
            discount: {
              kind: 'discount',
              promoName: '平台促销',
              headline: '-9%',
              detail: '-9%；亚马逊积分 498pt（1%）；奖励：购买 GT7 Pro 领取免费商品；网络通讯商更换优惠最高可节省 JPY20,000',
              endDate: '2026-01-15',
              remainingDays: 0,
            },
          },
        },
        own.points[1],
      ],
    };
    render(
      <TrendTables
        groups={[{ id: 'g1', mainKey: withOffer.key, series: [withOffer, cmp, other] }]}
        buckets={buckets}
        currency="usd"
        granularity="week"
        title="价格明细"
      />,
    );
    const lineEls = screen.getAllByTestId('detail-offer-line');
    expect(lineEls.map((el) => el.textContent)).toEqual([
      '是否绑赠：是',
      '分期：12期免息，每月 JPY 6,317 起',
      '促销权益：-9%；亚马逊积分 498pt（1%）；奖励：购买 GT7 Pro 领取免费商品；网络通讯商更换优惠最高可节省 JPY20,000',
    ]);
    for (const el of lineEls) {
      expect(el.style.overflow).not.toBe('hidden');
      expect(el.style.textOverflow).not.toBe('ellipsis');
      const strong = el.querySelector('strong');
      expect(strong?.style.fontWeight).toBe('600');
    }
    const offerCell = screen.getAllByTestId('detail-offer-cell')[0];
    expect(offerCell.style.minHeight).toBe('44px');
  });

  it('表头带币种、自动折叠无 offer 产品的空 offer 行、支持精简/完整切换及最末周高亮', () => {
    const withOffer: Series = {
      ...own,
      points: [
        {
          ...own.points[0],
          offer: {
            gift: {
              kind: 'gift',
              promoName: '平台促销',
              headline: 'FreeBuds SE 3 赠品',
              detail: 'FreeBuds SE 3 赠品',
              endDate: '2026-01-15',
              remainingDays: 0,
            },
          },
        },
        own.points[1],
      ],
    };
    render(
      <TrendTables
        groups={[{ id: 'g1', mainKey: withOffer.key, series: [withOffer, cmp] }]}
        buckets={buckets}
        currency="usd"
        granularity="week"
        title="价格明细"
      />,
    );
    const table = screen.getByRole('table');
    // 表头带币种（类型 · USD），产品价差 + 核心信息明细共 2 条表头
    expect(within(table).getAllByText('类型 · USD').length).toBe(2);
    expect(within(table).getAllByText('RRP').length).toBe(2);
    expect(within(table).getAllByText('折后价').length).toBe(2);
    expect(within(table).queryByText('RRP（USD）')).toBeNull();

    // withOffer 有 offer，cmp 无 offer → 只渲染 1 行 offer（空 offer 行自动折叠）
    expect(within(table).getAllByText('offer')).toHaveLength(1);

    // 最末周列头标有 data-latest-col="true"（价差区 + 明细区各 1 枚）
    const latestHeaders = table.querySelectorAll('[data-latest-col="true"]');
    expect(latestHeaders.length).toBe(2);

    // 切换至「精简」模式 → 只留 折后价 + 折扣率，隐藏 RRP / 平台 / offer
    fireEvent.click(within(screen.getByTestId('detail-density-toggle')).getByText('精简'));
    expect(within(table).queryAllByText('RRP')).toHaveLength(0);
    expect(within(table).queryAllByText('平台')).toHaveLength(0);
    expect(within(table).queryAllByText('offer')).toHaveLength(0);
    expect(within(table).getAllByText('折后价')).toHaveLength(2);
    expect(within(table).getAllByText('折扣率')).toHaveLength(2);

    // 切回「完整」模式恢复
    fireEvent.click(within(screen.getByTestId('detail-density-toggle')).getByText('完整'));
    expect(within(table).getAllByText('RRP')).toHaveLength(2);
    expect(within(table).getAllByText('平台')).toHaveLength(2);
    expect(within(table).getAllByText('offer')).toHaveLength(1);
  });

  it('明细表自带独立「美金 / 本币」双币开关：开启后表头切为「类型 · 双币」，基准价 / RRP / 折后价同显主副币', () => {
    render(
      <TrendTables
        groups={[{ id: 'g1', mainKey: own.key, series: [own, cmp] }]}
        buckets={buckets}
        currency="usd"
        granularity="week"
      />,
    );
    const toggle = screen.getByTestId('detail-dual-currency-toggle');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    const table = screen.getByRole('table');
    expect(within(table).getAllByText('类型 · USD')).toHaveLength(2);

    // 勾选「美金 / 本币」
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(within(table).getAllByText('类型 · 双币')).toHaveLength(2);
    // 基准行与折后价行同时渲染 $1,000 与本币（80 000 ₽）；RRP 行同时渲染 $1,200 与本币（96 000 ₽）
    expect(within(table).getAllByText('$1,000').length).toBeGreaterThanOrEqual(2);
    expect(within(table).getAllByText('80 000 ₽').length).toBeGreaterThanOrEqual(2);
    expect(within(table).getAllByText('$1,200').length).toBeGreaterThanOrEqual(1);
    expect(within(table).getAllByText('96 000 ₽').length).toBeGreaterThanOrEqual(1);

    // 取消勾选恢复单币
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(within(table).getAllByText('类型 · USD')).toHaveLength(2);
  });

  it('mergedOnly 模式（合并单图）：隐藏分页签切换、产品价差与价差基准，保留双币/密度/导出与去处理', () => {
    const groups: TableGroup[] = [
      { id: 'g1', label: 'Mate XT', mainKey: own.key, series: [own, cmp] },
      { id: 'g2', label: 'Pura 90s Pro Max', mainKey: cmp.key, series: [cmp, other] },
    ];
    adminState.admin = true;
    render(
      <TrendTables
        groups={groups}
        buckets={buckets}
        currency="usd"
        granularity="week"
        title="价格明细"
        mergedOnly
        baselineEditable
        onBaselineChange={vi.fn()}
      />,
    );
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('价格明细');
    expect(screen.queryByTestId('detail-layout-toggle')).toBeNull();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByTestId('detail-baseline')).toBeNull();
    expect(screen.queryByText('产品价差')).toBeNull();
    expect(screen.getByTestId('detail-dual-currency-toggle')).toBeTruthy();
    expect(screen.getByTestId('detail-density-toggle')).toBeTruthy();
    expect(screen.getByTestId('export-detail-xlsx')).toBeTruthy();
    expect(screen.getByTestId('detail-go-fix')).toBeTruthy();
    expect(screen.getAllByTestId('detail-prod-name')).toHaveLength(3);
  });

  it('产品组页签优先展示组名（g.label），不再显示冗长的基准产品名 + 配置', () => {
    const groups: TableGroup[] = [
      { id: 'g1', label: 'Mate XT', mainKey: own.key, series: [own, cmp] },
      { id: 'g2', label: '自定义折叠组', mainKey: cmp.key, series: [cmp, other] },
    ];
    render(
      <TrendTables
        groups={groups}
        buckets={buckets}
        currency="usd"
        granularity="week"
        baselineEditable
        onBaselineChange={vi.fn()}
      />,
    );
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Mate XT', '自定义折叠组']);
  });
});

describe('TrendTables · 去处理（前台 → 管理台价格明细）', () => {
  it('管理员：标题行「去处理」+ 明细区每个产品一枚小扳手，链接带 cc / industry / brand / model 参数', () => {
    adminState.admin = true;
    render(<TrendTables groups={[{ id: 'g1', mainKey: own.key, series: [own, cmp] }]} buckets={buckets} currency="usd" granularity="week" />);
    const go = screen.getByTestId('detail-go-fix');
    const goHref = go.getAttribute('href') ?? '';
    expect(goHref).toContain('p=config');
    expect(goHref).toContain('s=price');
    expect(goHref).toContain('view=table');
    expect(goHref).toContain('industry=');
    expect(goHref).toContain('weekFrom=');
    expect(goHref).toContain('weekTo=');
    const fixes = screen.getAllByTestId('detail-fix-product');
    expect(fixes.length).toBe(2);
    expect(fixes[0].getAttribute('href')).toContain('brand=HUAWEI');
    expect(fixes[0].getAttribute('href')).toContain('industry=');
    expect(fixes[0].className).toContain('tt-fix-link'); // 悬停才显示（CSS 控制 opacity）
  });

  it('非管理员：不出任何去处理入口', () => {
    adminState.admin = false;
    render(<TrendTables groups={[{ id: 'g1', mainKey: own.key, series: [own, cmp] }]} buckets={buckets} currency="usd" granularity="week" />);
    expect(screen.queryByTestId('detail-go-fix')).toBeNull();
    expect(screen.queryAllByTestId('detail-fix-product').length).toBe(0);
    adminState.admin = true;
  });
});
