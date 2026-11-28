// ============================================================
// WeekDetailCard 组件级测试（2026-11-03 单行摘要条紧凑化 · Eason 拍板
// design-proposals/volume-detail-card-compact.html 方案 A）：
// 单行渲染 / RRP 同值省略与异值挂小字 / 缺采 — /
// 迷你销毛行（单「模拟」标）/ 无数据态 / 本组对比入口。
// 模型级口径（缺采不借用、环比只对上一有价桶）见同目录 weekDetail.test.ts。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import WeekDetailCard from '../WeekDetailCard';
import type { WeekDetailModel } from '../weekDetail';

afterEach(cleanup);

const BASE: WeekDetailModel = {
  visible: true,
  date: '10-14',
  period: '2026W42',
  wowLabel: '周环比',
  volumeLabel: '周销量',
  rrp: '$595',
  price: '$595',
  wow: { text: '+1.2%', dir: 'up' },
  volume: '2,281',
  margin: { kind: 'empty', cost: '', margin: '', rate: '' },
};

function renderCard(model: Partial<WeekDetailModel> = {}, props: Partial<Parameters<typeof WeekDetailCard>[0]> = {}) {
  return render(
    <WeekDetailCard
      model={{ ...BASE, ...model }}
      identity={<span>身份宿主</span>}
      {...props}
    />,
  );
}

describe('WeekDetailCard · 单行摘要条', () => {
  it('常态：身份宿主、日期/桶号、折后价、环比胶囊、销量与本组对比入口同行渲染', () => {
    renderCard({}, { identityActions: <button type="button">本组对比（3）</button> });
    expect(screen.getByText('身份宿主')).toBeDefined();
    expect(screen.getByText('10-14')).toBeDefined();
    expect(screen.getByText('2026W42')).toBeDefined();
    expect(screen.getByText('$595')).toBeDefined();
    expect(screen.getByText('+1.2%')).toBeDefined();
    expect(screen.getByText('2,281')).toBeDefined();
    expect(screen.getByText('台')).toBeDefined();
    expect(screen.getByRole('button', { name: '本组对比（3）' })).toBeDefined();
  });

  it('RRP 同值省略（拍板②）：折后价 = RRP 时不出现 RRP 字样', () => {
    renderCard();
    expect(screen.queryByText(/^RRP/)).toBeNull();
  });

  it('RRP 异值：折后价旁挂「RRP $699」删除线小字', () => {
    renderCard({ rrp: '$699' });
    expect(screen.getByText('RRP $699')).toBeDefined();
    expect(screen.getByText('$595')).toBeDefined();
  });

  it('RRP 缺失时同样省略；缺采值显示 — 不借用', () => {
    renderCard({ rrp: null, price: null, wow: null, volume: null });
    expect(screen.queryByText(/^RRP/)).toBeNull();
    const dashes = screen.getAllByText('—');
    expect(dashes.length).toBeGreaterThanOrEqual(3);
  });

  it('无上一有价桶：环比显示 —，不出胶囊', () => {
    renderCard({ wow: null });
    expect(screen.getByText('周环比')).toBeDefined();
    expect(screen.queryByText('+1.2%')).toBeNull();
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(1);
  });

  it('销毛关（显式 false）：不出迷你销毛行', () => {
    const { container } = renderCard({}, { showMargin: false });
    expect(container.textContent).not.toContain('模拟');
    expect(container.textContent).not.toContain('当月成本');
  });

  it('销毛开 + 数据就绪：单「模拟」小标覆盖三值（拍板③）', () => {
    renderCard(
      { margin: { kind: 'ready', cost: '$404', margin: '$191', rate: '32.1%' } },
      { showMargin: true },
    );
    expect(screen.getAllByText('模拟').length).toBe(1);
    expect(screen.getByText('当月成本')).toBeDefined();
    expect(screen.getByText('$404')).toBeDefined();
    expect(screen.getByText('单台销毛')).toBeDefined();
    expect(screen.getByText('$191')).toBeDefined();
    expect(screen.getByText('销毛率')).toBeDefined();
    expect(screen.getByText('32.1%')).toBeDefined();
  });

  it('销毛开但当月无数据：三值显 —（竞品/空桶不借用）', () => {
    const { container } = renderCard({ margin: { kind: 'gap', cost: '', margin: '', rate: '' } }, { showMargin: true });
    expect(container.textContent).toContain('当月成本');
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(3);
  });

  it('无观察点：头部照常渲染（隐藏/店铺入口不随卡消失），指标区显提示', () => {
    renderCard({ visible: false, date: '', period: '' });
    expect(screen.getByText('身份宿主')).toBeDefined();
    expect(screen.getByText('该时间范围内无数据')).toBeDefined();
    expect(screen.queryByText('周环比')).toBeNull();
  });

  it('ARIA 摘要语义保留', () => {
    renderCard({}, { summaryId: 'volume-detail-0' });
    expect(screen.getByLabelText('当前观察点详细数值')).toBeDefined();
  });
});
