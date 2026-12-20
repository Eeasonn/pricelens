// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import RegionCountrySelect, { type RegionOption } from '../RegionCountrySelect';

const OPTIONS: RegionOption[] = [{
  value: 'APAC',
  label: '亚太',
  children: [
    { value: 'MY', label: '马来西亚', disabled: false },
    { value: 'XX', label: '锁定国', disabled: true },
  ],
}];

Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  writable: true,
  value: vi.fn((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

function renderSelect(onChange = vi.fn()) {
  const view = render(<RegionCountrySelect options={OPTIONS} ariaLabel="国家" onChange={onChange} />);
  fireEvent.mouseDown(screen.getByRole('combobox', { name: '国家' }));
  return { ...view, onChange };
}

afterEach(cleanup);

describe('RegionCountrySelect 默认国家搜索', () => {
  it.each(['马来', 'my', 'MY'])('用 %s 可以找到并选择同一个国家', async (term) => {
    const { container, onChange } = renderSelect();
    const input = container.querySelector('input')!;
    fireEvent.change(input, { target: { value: term } });
    const country = await screen.findByRole('menuitemcheckbox', { name: /马来西亚/ });
    fireEvent.click(country);
    expect(onChange).toHaveBeenCalledWith(['APAC', 'MY']);
  });

  it('部分国家代码不匹配，避免把用户带入错误国家', () => {
    const { container } = renderSelect();
    fireEvent.change(container.querySelector('input')!, { target: { value: 'M' } });
    expect(screen.queryByText('马来西亚', { exact: true })).toBeNull();
  });

  it('搜索命中锁定国家时仍不可选择', async () => {
    const onChange = vi.fn();
    const { container } = renderSelect(onChange);
    fireEvent.change(container.querySelector('input')!, { target: { value: '锁定国' } });
    const item = await screen.findByRole('menuitemcheckbox', { name: /锁定国/ });
    expect(item.className).toContain('ant-cascader-menu-item-disabled');
    fireEvent.click(item);
    expect(onChange).not.toHaveBeenCalled();
  });
});
