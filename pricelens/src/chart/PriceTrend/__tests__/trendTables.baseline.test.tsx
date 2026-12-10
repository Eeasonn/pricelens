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
  bucketId: `20262${n}`, xLabel: `0${n}-15`, anchorDate: `2026-0${n}-15`, rrp, price, missing: price == null, offer: null, url: 'https://shop.example/x', shopName: '店铺', channelName: 'DNS',
});
const own: Series = { key: 'own-huawei-pura-90s-pro-max__12+256gb', isOwn: true, brand: 'HUAWEI', label: 'Pura 90s Pro Max 12+256', skuIds: ['s-own'], color: '#c7000b', points: [mkPoint(1, 1000, 1200), mkPoint(2, 1100, null)] };
const cmp: Series = { key: 'cmp-apple-iphone-17-pro__12+256gb', isOwn: false, brand: 'APPLE', label: 'iPhone 17 Pro 12+256', skuIds: ['s-cmp'], color: '#1d1d1f', points: [mkPoint(1, 1200, 1300), mkPoint(2, 1210, 1300)] };
const other: Series = { key: 'cmp-samsung-galaxy-s26__12+256gb', isOwn: false, brand: 'SAMSUNG', label: 'Galaxy S26 12+256', skuIds: ['s-other'], color: '#00c', points: [mkPoint(1, 900, 1000), mkPoint(2, 910, 1000)] };
const buckets: DetailBucket[] = own.points.map((p) => ({ id: p.bucketId, xLabel: p.xLabel, anchorDate: p.anchorDate }));

afterEach(cleanup);

const openSelect = async (combobox: HTMLElement) => {
  fireEvent.mouseDown(combobox.closest('.ant-select-selector') ?? combobox);
  return await screen.findAllByRole('option');
};

describe('TrendTables · 页签价差基准', () => {
  it('baselineEditable：页签旁出「价差基准」切换，当前值 = 本组基准；换成别的产品 → onBaselineChange(组 id, 系列 key)', async () => {
    const groups: TableGroup[] = [{ id: 'g1', mainKey: own.key, series: [own, cmp, other] }];
    const onBaselineChange = vi.fn();
    render(<TrendTables groups={groups} buckets={buckets} currency="usd" granularity="week" title="分列价格明细" baselineEditable onBaselineChange={onBaselineChange} />);
    const picker = screen.getByTestId('detail-baseline');
    expect(picker.textContent).toContain('价差基准');
    expect(screen.getByRole('combobox', { name: /价差基准/ })).toBeTruthy();
    // 价差区相对当前基准（own）：两行对比
    expect(screen.getAllByText('价差').length).toBe(2);
    const options = await openSelect(screen.getByRole('combobox', { name: /价差基准/ }));
    // 传播名落地（2026-12-02）：维护了传播名的型号直接用传播名原文（不再叠加品牌词）
    expect(options.map((o) => o.textContent)).toEqual(['无（只看价格）', 'Pura 90s Pro Max 12+256', 'iPhone 17 Pro 12+256', 'Galaxy S26 12+256']);
    fireEvent.click(options[2]);
    expect(onBaselineChange).toHaveBeenCalledWith('g1', cmp.key);
    fireEvent.click(options[0]);
    expect(onBaselineChange).toHaveBeenLastCalledWith('g1', null);
  });

  it('基准换人后价差区跟着换：以 cmp 为基准 → 对比行是 own / other；选「无」→ 价差区不出', () => {
    const r = render(<TrendTables groups={[{ id: 'g1', mainKey: cmp.key, series: [own, cmp, other] }]} buckets={buckets} currency="usd" granularity="week" title="分列价格明细" baselineEditable onBaselineChange={() => {}} />);
    const table = screen.getByRole('table');
    const headers = within(table).getAllByRole('rowheader').map((h) => h.textContent?.trim());
    expect(headers.some((h) => h?.includes('Pura 90s Pro Max'))).toBe(true); // own 变成对比行
    expect(within(table).getByText('基准').closest('[role="row"]')?.textContent).toContain('iPhone 17 Pro');
    r.rerender(<TrendTables groups={[{ id: 'g1', mainKey: null, series: [own, cmp, other] }]} buckets={buckets} currency="usd" granularity="week" title="分列价格明细" baselineEditable onBaselineChange={() => {}} />);
    expect(within(screen.getByRole('table')).queryByText('产品价差')).toBeNull();
    expect(screen.getByTestId('detail-baseline').textContent).toContain('无（只看价格）');
  });

  it('不给 baselineEditable（对标视图）就没有切换', () => {
    render(<TrendTables groups={[{ id: 'g1', mainKey: own.key, series: [own, cmp] }]} buckets={buckets} currency="usd" granularity="week" />);
    expect(screen.queryByTestId('detail-baseline')).toBeNull();
  });

  it('价差红蓝语义（对齐 DESIGN.md）：竞品更贵（rich）蓝、竞品更便宜（cheap）红；价差基准 Select 放宽；offer 单元格两行截断', () => {
    const withOffer: Series = {
      ...own,
      points: [
        {
          ...own.points[0],
          offer: {
            gift: {
              kind: 'gift',
              promoName: '平台促销',
              headline: 'FreeBuds Pro 4 + 两年延保 + 24期免息分期直降权益大礼包超长文案测试',
              detail: 'FreeBuds Pro 4 + 两年延保 + 24期免息分期直降权益大礼包超长文案测试',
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
        title="分列价格明细"
        baselineEditable
        onBaselineChange={() => {}}
      />,
    );
    // cmp=1200 vs own=1000 → +20.0% (rich) → color.link 蓝
    expect(screen.getByText('+20.0%').style.color).toBe('rgb(0, 112, 243)');
    // other=900 vs own=1000 → −10.0% (cheap) → color.error 红（与折扣率行的 −10.0% 区分，取 role=cell 的价差格）
    const diffCheapCell = screen.getAllByText('−10.0%').find((el) => el.getAttribute('role') === 'cell') as HTMLElement;
    expect(diffCheapCell).toBeTruthy();
    expect(diffCheapCell.style.color).toBe('rgb(238, 0, 0)');
    // 价差基准 Select minWidth >= 250px
    const selectEl = screen.getByTestId('detail-baseline').querySelector('.ant-select') as HTMLElement;
    expect(selectEl.style.minWidth).toBe('250px');
    // offer 文本两行截断
    const offerSpan = screen.getByText(/FreeBuds Pro 4/);
    expect(offerSpan.style.overflow).toBe('hidden');
    expect(offerSpan.style.webkitLineClamp || (offerSpan.style as unknown as Record<string, string>)['-webkit-line-clamp']).toBe('2');
  });

  it('基准行显示主品各周实际折后价、表头带币种、自动折叠无 offer 产品的空 offer 行、支持精简/完整切换及最末周高亮', () => {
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
        title="分列价格明细"
        baselineEditable
        onBaselineChange={() => {}}
      />,
    );
    const table = screen.getByRole('table');
    // 表头带币种（类型 · USD），明细类型列简化为 RRP / 折后价
    expect(within(table).getAllByText('类型 · USD').length).toBe(2);
    expect(within(table).getAllByText('RRP').length).toBe(2);
    expect(within(table).getAllByText('折后价').length).toBe(2);
    expect(within(table).queryByText('RRP（USD）')).toBeNull();

    // 产品价差「基准」行不再留空，而是渲染主品实价（1,000 / 1,100）
    const basePrices = within(table).getAllByTestId('diff-base-price').map((el) => el.textContent);
    expect(basePrices).toEqual(['1,000', '1,100']);

    // withOffer 有 offer，cmp 无 offer → 只渲染 1 行 offer（空 offer 行自动折叠）
    expect(within(table).getAllByText('offer')).toHaveLength(1);

    // 最末周列头标有 data-latest-col="true"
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
