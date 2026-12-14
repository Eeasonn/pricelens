// @vitest-environment jsdom
// 2026-12-05 全系统审计回归（Track A & AUD-D1）：品牌去重、TrendTables 表头与价差基准、PlacementPanel 坐标重算
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { fullModelName, modelNameWithoutBrand } from '../../../components/BrandMark';
import TrendTables from '../TrendTables';
import PlacementPanel from '../PlacementPanel';
import type { DetailBucket, TableGroup } from '../tableModel';
import type { PlacementItem, PlacementPanelModel } from '../columnsModel';
import type { CurrencyMode, Granularity, Series, SeriesPoint } from '../../../dataModel/types';

import type { XlsxSheet } from '../../../dataModel/xlsx';

const xlsxCalls: { sheets: XlsxSheet[]; file: string }[] = [];
vi.mock('../../../dataModel/xlsx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../dataModel/xlsx')>();
  return {
    ...actual,
    downloadXlsx: (sheets: XlsxSheet[], file: string) => {
      xlsxCalls.push({ sheets, file });
    },
  };
});

afterEach(() => {
  cleanup();
  xlsxCalls.length = 0;
});

describe('AUD-D1: 品牌名与型号/传播名去重', () => {
  it('穿戴/平板自带品牌词不再拼成双倍前缀', () => {
    expect(fullModelName('HUAWEI', 'Huawei Watch Ultimate 2')).toBe('Huawei Watch Ultimate 2');
    expect(fullModelName('APPLE', 'Apple Watch Ultra 3')).toBe('Apple Watch Ultra 3');
    expect(modelNameWithoutBrand('HUAWEI', 'HUAWEI WATCH GT 6')).toBe('WATCH GT 6');
  });
});

describe('AUD-A1 / AUD-A2: TrendTables 表头、价差 sheet 基准名与语义行', () => {
  const mkPoint = (n: number, price: number | null): SeriesPoint => ({
    bucketId: `20262${n}`,
    xLabel: `0${n}-15`,
    anchorDate: `2026-0${n}-15`,
    rrp: 1200,
    price,
    missing: price == null,
    offer: null,
    url: '',
    shopName: 'Sample Store',
    channelName: 'DNS',
  });
  const own: Series = {
    key: 'own-huawei-pura-90s-pro-max__12+256gb',
    isOwn: true,
    brand: 'HUAWEI',
    label: 'Pura 90s Pro Max 12+256',
    skuIds: ['s-own'],
    color: '#c7000b',
    points: [mkPoint(1, 1000), mkPoint(2, 1050)],
  };
  const cmp: Series = {
    key: 'cmp-apple-iphone-18-pro-max__12+256gb',
    isOwn: false,
    brand: 'APPLE',
    label: 'iPhone 18 Pro Max 12+256',
    skuIds: ['s-cmp'],
    color: '#1d1d1f',
    points: [mkPoint(1, 1200), mkPoint(2, 1250)],
  };
  const groups: TableGroup[] = [{ id: 'g1', mainKey: own.key, series: [own, cmp] }];
  const buckets: DetailBucket[] = own.points.map((p) => ({ id: p.bucketId, xLabel: p.xLabel, anchorDate: p.anchorDate }));

  it('周列表头第 2 行只写 MM-DD 不重复周号，导出周行+日期行且合并非时间表头，价差 sheet 基准列写基准产品名', () => {
    render(<TrendTables groups={groups} buckets={buckets} currency={'usd' as CurrencyMode} granularity={'week' as Granularity} />);
    const colHdr = document.querySelector('[data-bucket-col="202621"]')!;
    expect(colHdr.textContent).toBe('W2101-15');
    expect(colHdr.textContent).not.toContain('2026W21');
    expect(colHdr.getAttribute('title')).toBe('2026W21 · 01-15');

    fireEvent.click(screen.getByTestId('export-detail-xlsx'));
    expect(xlsxCalls.length).toBe(1);
    const diffSheet = xlsxCalls[0].sheets[0];
    const diffRows = diffSheet.rows;
    expect(diffSheet.name).toBe('价差');
    expect(diffSheet.headerRows).toBe(2);
    expect(diffSheet.merges).toHaveLength(3);
    expect(String(diffRows[0][3])).toBe('2026W21');
    expect(String(diffRows[1][3])).toBe('01-15');
    // 基准列是基准产品名（非裸品牌名「华为」）
    expect(String(diffRows[2][0])).not.toBe('华为');
    expect(String(diffRows[2][0])).toContain('Pura 90s Pro Max');
    expect(xlsxCalls[0].sheets[1]?.name).toBe('明细');

    // 价差区 + 明细区使用 role="row" 包裹语义行
    const semanticRows = document.querySelectorAll('[role="table"] [role="row"]');
    expect(semanticRows.length).toBeGreaterThanOrEqual(10);
  });
});

describe('AUD-A2: PlacementPanel 坐标签名响应 it.y 变化与全隐藏区分', () => {
  const mkItem = (y: number): PlacementItem => ({
    selKey: 'k1',
    seriesKey: 'k1__s',
    brand: 'HUAWEI',
    isOwn: true,
    label: { brand: '华为', model: 'Huawei Watch Ultimate 2', config: '' },
    price: 500,
    rrp: null,
    change: null,
    missing: false,
    lastPriced: null,
    y,
    yLabel: '$500',
  });

  it('同一产品 y 坐标随共享域偏移时，摆位框 top 位置同步更新', () => {
    const modelA: PlacementPanelModel = { key: 'b|HW', items: [mkItem(30)], missing: [] };
    const modelB: PlacementPanelModel = { key: 'b|HW', items: [mkItem(210)], missing: [] };
    const { rerender } = render(
      <PlacementPanel
        label="华为"
        panel={modelA}
        plotHeight={320}
        plotTop={36}
        endBucket="202648"
        granularity="week"
        currency="usd"
        hiddenKeys={new Set()}
      />,
    );
    const topBefore = screen.getByTestId('placement-box').style.top ?? '';
    rerender(
      <PlacementPanel
        label="华为"
        panel={modelB}
        plotHeight={320}
        plotTop={36}
        endBucket="202648"
        granularity="week"
        currency="usd"
        hiddenKeys={new Set()}
      />,
    );
    const topAfter = screen.getByTestId('placement-box').style.top ?? '';
    expect(topBefore).not.toBe('');
    expect(topAfter).not.toBe(topBefore);
  });

  it('全部系列被图例隐藏时显示恢复提示而非「均无价格」', () => {
    const model: PlacementPanelModel = { key: 'b|HW', items: [mkItem(80)], missing: [] };
    render(
      <PlacementPanel
        label="华为"
        panel={model}
        plotHeight={320}
        plotTop={36}
        endBucket="202648"
        granularity="week"
        currency="usd"
        hiddenKeys={new Set(['k1__s'])}
      />,
    );
    expect(screen.getByText('该组已选产品均已隐藏，点击顶部图例恢复')).toBeTruthy();
  });

  it('PlacementPanel 只勾选 RRP 时悬浮卡不再显示重复的「折后价」列，且使用 stale 周的 rrp', () => {
    const model: PlacementPanelModel = {
      key: 'b|HW',
      items: [{
        selKey: 'k1', seriesKey: 'k1__s', brand: 'HUAWEI', isOwn: true,
        label: { brand: '华为', model: 'Pura 80', config: '12+512GB' },
        price: 1100, rrp: 1200, change: null, missing: false, lastPriced: null, stale: true, staleWeek: '202646', y: 80, yLabel: '$1,200',
      }],
      missing: [],
    };
    render(
      <PlacementPanel
        label="华为"
        panel={model}
        plotHeight={320}
        plotTop={36}
        endBucket="202648"
        granularity="week"
        currency="usd"
        priceTypes={{ discounted: false, rrp: true }}
        hiddenKeys={new Set()}
      />,
    );
    // 2026-12-12：摆位卡悬停不再弹浮窗，RRP 价格直接在摆位卡上展示
    expect(screen.getByTestId('placement-line2').textContent).toContain('$1,200');
    fireEvent.mouseEnter(screen.getByTestId('placement-box'));
    expect(screen.queryByTestId('placement-tip')).toBeNull();
  });
});
