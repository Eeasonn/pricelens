// ============================================================
// 2026-12-04 审计修复 D-14 · 国家选择器占位符写死「欧亚 / R国」。
// 修复前：`placeholder={current ? '选择国家' : '欧亚 / R国'}`——国家维表（dimRegion）未就绪时，
// 无论当前国家是哪国都显示「欧亚 / R国」（例如从 ?c=AE 链接进入、维表尚未替换的那一帧）。
// 期望：不出现针对某一国家的写死文案（产品硬规则：国家相关不硬编码），占位符是通用的「选择国家」。
// 这里把维表置空来复现「未就绪」那一帧。
// ============================================================
// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { FiltersProvider } from '../../../state/FiltersContext';
import CountryBox from '../CountryBox';

vi.mock('../../../data', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../data')>()),
  dimRegion: [],
}));

afterEach(cleanup);

it('D-14 · 国家维表未就绪时占位符是通用的「选择国家」，不写死某个国家', () => {
  render(
    <FiltersProvider>
      <CountryBox />
    </FiltersProvider>,
  );
  expect(screen.getByText('选择国家')).toBeTruthy();
  expect(screen.queryByText('欧亚 / R国')).toBeNull();
});
