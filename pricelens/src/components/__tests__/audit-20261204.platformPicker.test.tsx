// ============================================================
// 2026-12-04 审计修复 D-10 / D-12 · 取价平台浮层（真实组件 + 真实维表）：
//  · D-12：数据重构后一个国家每个平台只有一条渠道、事实行没有店铺 / 卖家。修复前浮层是
//    「平台 ｜ 渠道 ｜ 卖家」三列——渠道列与平台同名、卖家列只有一行「—」，还可以勾选提交；
//    「自动取价」说明写「设了默认店铺就只取该店铺」。
//  · D-10：① 搜索无命中只有通用的「暂无数据」，没有清除入口；② platform 域的「平台自动」
//    胶囊在 scopePlatform 缺省时会提交 platforms: ['']。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import ChannelSelectPopover from '../ChannelSelectPopover';
import { dimChannel } from '../../data';
import { defaultPlatformOf } from '../../dataModel/aggregate';
import type { PlatformSelection } from '../../state/filtersTypes';

afterEach(cleanup);

const CC = 'RU';
const SKU = 'own-huawei-pura-90s-pro-max__12-256gb__black';
/** 该国有数据的平台（维表首次出现序，去重） */
const platformsOf = (cc: string): string[] => {
  const out: string[] = [];
  for (const c of dimChannel) {
    if (c.country_code === cc && !out.includes(c.platform)) out.push(c.platform);
  }
  return out;
};
const rowLabels = (): (string | null)[] => screen.getAllByRole('treeitem').map((r) => r.getAttribute('aria-label'));

describe('D-12 · 取价平台浮层只剩平台一层', () => {
  it('平台单层：行 = 该国的平台；没有渠道 / 卖家列、「—」卖家行、「· N 店铺 / · N 周」小注', () => {
    render(<ChannelSelectPopover cc={CC} skuIds={[SKU]} current={null} onPick={vi.fn()} />);

    expect(platformsOf(CC).length).toBeGreaterThan(1); // 前置：该国不止一个平台
    expect(rowLabels()).toEqual(platformsOf(CC));
    // 修复前：三列「平台 ｜ 渠道 ｜ 卖家」，可见文字里有「渠道」「卖家」「— · N 周」「· 1 店铺」
    expect(document.body.textContent).not.toMatch(/渠道|卖家|店铺|周|—/);
  });

  it('「自动」的说明 = 自动 = 国家默认平台的最低在架价；默认平台行带「默认」徽标（只有一行）', async () => {
    render(<ChannelSelectPopover cc={CC} skuIds={[SKU]} current={{ platforms: ['DNS'], shopIds: [] }} onPick={vi.fn()} withAuto />);

    const auto = screen.getByRole('button', { name: /自动取价/ });
    expect(auto.getAttribute('aria-label')).toBe('自动取价：自动 = 国家默认平台的最低在架价');
    fireEvent.click(screen.getByRole('button', { name: '口径说明' }));
    expect(await screen.findByText('自动 = 国家默认平台的最低在架价')).toBeTruthy();
    // 修复前：说明写「设了默认店铺就只取该店铺；没设则在国家默认平台的全部渠道内取最低」
    expect(document.body.textContent).not.toMatch(/默认店铺|全部渠道/);

    const def = defaultPlatformOf(CC)!;
    expect(within(screen.getByRole('treeitem', { name: def })).getByText('默认')).toBeTruthy();
    expect(screen.getAllByText('默认')).toHaveLength(1);
  });

  it('未固定时：「自动」为按下态、平台行都不高亮；再点别的平台行 = 固定到该平台', () => {
    const onPick = vi.fn();
    const { rerender } = render(<ChannelSelectPopover cc={CC} skuIds={[SKU]} current={null} onPick={onPick} withAuto />);
    expect(screen.getByRole('button', { name: /自动取价/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('treeitem', { selected: true })).toBeNull();

    const target = platformsOf(CC).find((p) => p !== defaultPlatformOf(CC))!;
    fireEvent.click(screen.getByRole('treeitem', { name: target }));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith({ platforms: [target], shopIds: [] });

    rerender(<ChannelSelectPopover cc={CC} skuIds={[SKU]} current={{ platforms: [target], shopIds: [] }} onPick={onPick} withAuto />);
    expect(screen.getByRole('button', { name: /自动取价/ }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('treeitem', { name: target }).getAttribute('aria-selected')).toBe('true');
  });

  it('已固定时点「自动」= 提交 null（回到国家默认平台）', () => {
    const onPick = vi.fn();
    render(<ChannelSelectPopover cc={CC} skuIds={[SKU]} current={{ platforms: ['DNS'], shopIds: [] }} onPick={onPick} withAuto />);
    fireEvent.click(screen.getByRole('button', { name: /自动取价/ }));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith(null);
  });

  it('不带 withAuto（多平台对比的 chip 改选）：没有「自动」胶囊与「默认」徽标；点行只提交真实平台', () => {
    const onPick = vi.fn();
    render(<ChannelSelectPopover cc={CC} skuIds={[SKU]} current={{ platforms: ['DNS'], shopIds: [] }} onPick={onPick} />);
    expect(screen.queryByRole('button', { name: /自动/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '口径说明' })).toBeNull();
    expect(screen.queryByText('默认')).toBeNull();

    for (const row of screen.getAllByRole('treeitem')) fireEvent.click(row);
    const picks = onPick.mock.calls.map((c) => c[0] as PlatformSelection);
    expect(picks.map((p) => p.platforms[0])).toEqual(platformsOf(CC));
    // D-10②：修复前 platform 域底部胶囊在 scopePlatform 缺省时提交 platforms: ['']
    expect(picks.every((p) => p.platforms.length === 1 && p.platforms[0] !== '' && p.shopIds.length === 0 && p.seller == null)).toBe(true);
  });
});

describe('D-10 · 搜索无命中的说明与清除入口', () => {
  it('搜索词无任何命中：显示「没有匹配的平台」与「清除搜索」；清除后平台列表恢复', async () => {
    render(<ChannelSelectPopover cc={CC} skuIds={[SKU]} current={null} onPick={vi.fn()} />);
    const input = screen.getByRole('textbox', { name: '搜索平台' }) as HTMLInputElement;

    fireEvent.change(input, { target: { value: 'zzzz-没有这个平台' } });
    expect(await screen.findByText('没有匹配的平台')).toBeTruthy();
    // 修复前：结果列只有通用空文案「暂无数据」，原三列树被 display:none
    expect(screen.queryByText('暂无数据')).toBeNull();
    expect(screen.queryAllByRole('treeitem')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(input.value).toBe('');
    expect(rowLabels()).toEqual(platformsOf(CC));
  });

  it('搜索按平台名过滤（不区分大小写）：输入 ozon 只剩 OZON', () => {
    render(<ChannelSelectPopover cc={CC} skuIds={[SKU]} current={null} onPick={vi.fn()} />);
    fireEvent.change(screen.getByRole('textbox', { name: '搜索平台' }), { target: { value: 'ozoN' } });
    expect(rowLabels()).toEqual(['OZON']);
  });
});
