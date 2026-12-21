// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import OnlinePublishButton from '../OnlinePublishButton';

const api = vi.hoisted(() => ({
  status: vi.fn(), publish: vi.fn(), unsaved: vi.fn(), note: vi.fn(),
}));
vi.mock('../../../data/publishApi', () => ({ fetchOnlineStatus: api.status, publishOnline: api.publish }));
vi.mock('../../../data/serviceMode', () => ({ hasUnsavedAdminChanges: api.unsaved }));
vi.mock('../../../data/adminApi', () => ({ ifMatchHeaders: () => ({ 'If-Match': '"reviewed"' }), noteTablesVersion: api.note }));

const renderButton = () => render(<AntdApp><OnlinePublishButton /></AntdApp>);

describe('运营台线上发布', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.unsaved.mockReturnValue(false);
    api.status.mockResolvedValue({ enabled: true, active: false, phase: 'idle', tablesVersion: 'latest' });
  });
  afterEach(cleanup);

  it('只在显式启用的本机显示', async () => {
    api.status.mockResolvedValue({ enabled: false });
    renderButton();
    await waitFor(() => expect(api.status).toHaveBeenCalled());
    expect(screen.queryByTestId('header-online-publish')).toBeNull();
  });

  it('有未保存编辑时阻止上线', async () => {
    api.unsaved.mockReturnValue(true);
    renderButton();
    fireEvent.click(await screen.findByTestId('header-online-publish'));
    expect(api.publish).not.toHaveBeenCalled();
  });

  it('导入新版本后不把旧回执显示成当前已上线', async () => {
    api.status.mockResolvedValue({ enabled: true, active: false, phase: 'success', week: '202651',
      sourceVersion: 'previous', tablesVersion: 'changed' });
    render(<AntdApp><OnlinePublishButton onPricesImported={vi.fn()} /></AntdApp>);
    await screen.findByTestId('ops-import-prices');
    expect(screen.queryByTestId('header-online-receipt')).toBeNull();
    expect(api.publish).not.toHaveBeenCalled();
  });

  it('按当前审核版本提交一次，部署中禁用按钮', async () => {
    renderButton();
    const button = await screen.findByTestId('header-online-publish');
    const running = { enabled: true, active: true, phase: 'deploying' };
    api.publish.mockResolvedValue(running);
    api.status.mockResolvedValue(running);
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(button.textContent).toContain('正在上线'));
    expect(api.publish).toHaveBeenCalledTimes(1);
    expect(api.publish).toHaveBeenCalledWith('reviewed');
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(screen.queryByTestId('header-online-receipt')).toBeNull();
  });

  it('仅成功后显示可直达验证页面的周次', async () => {
    renderButton();
    const button = await screen.findByTestId('header-online-publish');
    api.publish.mockResolvedValue({ enabled: true, active: true, phase: 'checking' });
    api.status.mockResolvedValue({ enabled: true, active: false, phase: 'success', week: '202651', weekRows: 6927,
      site: 'https://example.org/view/', sourceVersion: 'after', tablesVersion: 'after' });
    fireEvent.click(button);
    const receipt = await screen.findByTestId('header-online-receipt');
    expect(receipt.textContent).toContain('W51 已上线');
    expect(receipt.getAttribute('href')).toBe('https://example.org/view/');
    expect(api.note).toHaveBeenCalledWith('after');
  });
});
