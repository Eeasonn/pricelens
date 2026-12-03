// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import CoverageOverview from '../CoverageOverview';
import { PageProvider } from '../../state/PageContext';
import { FiltersProvider } from '../../state/FiltersContext';
import { startAuthSession } from '../../auth/session';

if (typeof window !== 'undefined' && !window.matchMedia) {
  window.matchMedia = ((query: string): MediaQueryList => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

afterEach(cleanup);

function renderOverview() {
  startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'server' });
  window.history.replaceState(null, '', '/?p=coverage');
  return render(
    <AntdApp>
      <PageProvider>
        <FiltersProvider>
          <CoverageOverview />
        </FiltersProvider>
      </PageProvider>
    </AntdApp>,
  );
}

describe('CoverageOverview · 全球覆盖总览看板', () => {
  it('渲染 5 枚 KPI、国家×平台×产业覆盖矩阵、以及品牌覆盖榜单与产品目录联动', () => {
    renderOverview();
    expect(screen.getByTestId('kpi-countries').textContent).toContain('国');
    expect(screen.getByTestId('kpi-platforms').textContent).toContain('国别渠道');
    expect(screen.getByTestId('kpi-brands').textContent).toContain('华为');
    expect(screen.getByTestId('kpi-products').textContent).toContain('型号');

    // 国家×平台矩阵含已知国家行
    expect(screen.getByTestId('coverage-country-row-RU')).toBeTruthy();
    expect(screen.getByTestId('coverage-country-row-DE')).toBeTruthy();

    // 品牌榜单：华为默认高亮；切换苹果后右侧目录切换为 Apple
    const brandDetail = screen.getByTestId('coverage-brand-detail');
    expect(brandDetail.textContent).toContain('Huawei');
    fireEvent.click(screen.getByTestId('coverage-brand-item-APPLE'));
    expect(screen.getByTestId('coverage-brand-detail').textContent).toContain('Apple');

    // 搜索过滤只留匹配国家
    const search = screen.getByLabelText('搜索覆盖范围');
    fireEvent.change(search, { target: { value: '德国' } });
    expect(screen.queryByTestId('coverage-country-row-DE')).toBeTruthy();
    expect(screen.queryByTestId('coverage-country-row-RU')).toBeNull();
  });
});
