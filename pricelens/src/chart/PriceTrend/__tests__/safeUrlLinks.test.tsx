// @vitest-environment jsdom
// 2026-12-04 审计 B-16 / C-20：数据表里的链接进 <a href> 前过协议白名单（safeHttpUrl）。
// 覆盖三处入口：时点面板店铺来源链接、管理台外链组件 ExtLink、明细表产品名链接。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import PriceSummary from '../PriceSummary';
import { ExtLink, ReadOnlyEditCell } from '../../../pages/admin/adminUi';
import TrendTables from '../TrendTables';
import type { PriceSummaryItem } from '../chartModel';
import type { Series } from '../../../dataModel/types';
import type { DetailBucket, TableGroup } from '../tableModel';

const item = (url: string): PriceSummaryItem => ({
  key: 'k', brand: 'HUAWEI', name: 'Pura 90s Pro Max', color: '#c7000b', price: 1000, rrp: 1200, discount: 1000 / 1200 - 1,
  asOf: '11-25', asOfBucket: '202648', shop: '示例店铺', url,
});

afterEach(cleanup);

describe('外链协议白名单（safeHttpUrl）落到三处入口', () => {
  it('时点面板：https 来源渲染成链接；「打开链接」这类文字只显示店铺名、不可点', () => {
    const { unmount } = render(<PriceSummary items={[item('https://example.com/p')]} currency="usd" granularity="week" />);
    expect(screen.getByRole('link', { name: /示例店铺/ }).getAttribute('href')).toBe('https://example.com/p');
    unmount();
    render(<PriceSummary items={[item('打开链接')]} currency="usd" granularity="week" />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('示例店铺')).toBeTruthy();
    cleanup();
    render(<PriceSummary items={[item('javascript:alert(1)')]} currency="usd" granularity="week" />);
    expect(document.querySelector('a[href^="javascript"]')).toBeNull();
  });

  it('管理台 ExtLink：http(s) 正常外链；非 URL 文字退化为不可点的文字（title 保留原值便于排查）', () => {
    const { unmount } = render(<ExtLink href="https://example.com/x">示例店铺</ExtLink>);
    const a = screen.getByRole('link', { name: /示例店铺/ });
    expect(a.getAttribute('href')).toBe('https://example.com/x');
    expect(a.getAttribute('rel')).toContain('noopener');
    unmount();
    render(<ExtLink href="打开链接" title="NOON · 打开链接">NOON</ExtLink>);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('NOON').parentElement!.getAttribute('title')).toBe('NOON · 打开链接');
  });

  it('管理台编辑守卫：IME 与 Safari 229 不提交，普通 Enter+blur 只提交一次', () => {
    const onChange = vi.fn();
    render(<ReadOnlyEditCell value="Amazon" canEdit ariaLabel="默认平台" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: '编辑默认平台' }));
    const input = screen.getByRole('textbox', { name: '默认平台' });
    fireEvent.change(input, { target: { value: 'Noon' } });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13, isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229, isComposing: false });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13, isComposing: false });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('Noon');
  });

  it('ReadOnlyEditCell 自定义 renderEditor：IME/229 与 Esc 零提交，普通 Enter+blur 只提交一次', () => {
    const onChange = vi.fn();
    render(
      <ReadOnlyEditCell
        value="Amazon"
        canEdit
        ariaLabel="默认平台"
        onChange={onChange}
        renderEditor={({ value, setValue, commitNow, cancel, autoFocus, ariaLabel }) => (
          <input
            aria-label={ariaLabel}
            autoFocus={autoFocus}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onBlur={(e) => commitNow(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitNow(e.currentTarget.value, e);
              if (e.key === 'Escape') cancel();
            }}
          />
        )}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '编辑默认平台' }));
    const input = screen.getByRole('textbox', { name: '默认平台' });
    fireEvent.change(input, { target: { value: 'Noon' } });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13, isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229, isComposing: false });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13, isComposing: false });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('Noon');

    fireEvent.click(screen.getByRole('button', { name: '编辑默认平台' }));
    const escaped = screen.getByRole('textbox', { name: '默认平台' });
    fireEvent.change(escaped, { target: { value: '取消值' } });
    fireEvent.keyDown(escaped, { key: 'Escape' });
    fireEvent.blur(escaped);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('明细表：产品名链接只在取数链接是 http(s) 时出现', () => {
    const mk = (url: string): Series => ({
      key: 'own-huawei-pura-90s-pro-max__12+256gb', isOwn: true, brand: 'HUAWEI', label: 'Pura 90s Pro Max 12+256', skuIds: ['s-own'], color: '#c7000b',
      points: [{ bucketId: '202648', xLabel: '11-25', anchorDate: '2026-11-25', rrp: 1200, price: 1000, missing: false, offer: null, url, shopName: '示例店铺', channelName: 'DNS' }],
    });
    const buckets: DetailBucket[] = [{ id: '202648', xLabel: '11-25', anchorDate: '2026-11-25' }];
    const renderTable = (url: string): { container: HTMLElement; unmount: () => void } => {
      const s = mk(url);
      const groups: TableGroup[] = [{ id: 'g1', mainKey: s.key, series: [s] }];
      return render(<TrendTables groups={groups} buckets={buckets} currency={'usd'} granularity={'week'} />);
    };
    const ok = renderTable('https://example.com/p');
    expect(ok.container.querySelector('a.tt-prod-link')?.getAttribute('href')).toBe('https://example.com/p');
    ok.unmount();
    const bad = renderTable('打开链接');
    expect(bad.container.querySelector('a.tt-prod-link')).toBeNull();
  });
});
