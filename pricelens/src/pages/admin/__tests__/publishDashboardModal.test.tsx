// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { noteServerAppMode, resetServerAppModeForTest } from '../../../appSurface';

const fetchStatusMock = vi.fn();
const publishMock = vi.fn();
const exportZipMock = vi.fn();

vi.mock('../../../data/publishApi', () => ({
  fetchDashboardPublishStatus: (...args: unknown[]) => fetchStatusMock(...args),
  publishDashboardData: (...args: unknown[]) => publishMock(...args),
  downloadDashboardBundleZip: (...args: unknown[]) => exportZipMock(...args),
}));

vi.mock('../../../auth/session', () => ({
  useAuthSession: () => ({ user: 'admin', role: 'admin', displayName: '管理员' }),
  changeOwnPassword: vi.fn(),
  logout: vi.fn(),
  clearAuthSession: vi.fn(),
}));

vi.mock('../../../data/serviceMode', () => ({
  isServiceMode: () => true,
  hasUnsavedAdminChanges: () => false,
  fetchWithTimeout: vi.fn(),
  isAbortError: () => false,
  fetchServerPack: vi.fn(async () => ({ ok: false, reason: 'none' })),
  fetchServerPackWhenReady: vi.fn(async (r: unknown) => r),
  setWatchedPackBaseline: vi.fn(),
}));

vi.mock('../../../state/PageContext', () => ({
  usePage: () => ({ page: 'dashboard', go: vi.fn() }),
}));

import PublishDashboardModal from '../PublishDashboardModal';
import PageHeader from '../../../components/PageHeader';
import { getUnpublishedChanges, noteUnpublishedChanges, resetUnpublishedChangesForTest } from '../../../data/packScope';

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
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
});

afterEach(() => {
  cleanup();
  resetServerAppModeForTest();
  resetUnpublishedChangesForTest();
  vi.clearAllMocks();
});

const SAMPLE_STATUS = {
  appMode: 'datatool' as const,
  storageMode: 'csv' as const,
  targetKind: 'csv' as const,
  targetLabel: '/tmp/PriceAgent-Dashboard/data',
  workTablesVersion: 'ver-new-2',
  tablesVersion: 'working-preview-2',
  hasPendingRawCommit: false,
  preview: {
    workRows: 12340,
    dashboardRows: 4560,
    collapsedVersions: 7780,
    invalidSkipped: 12,
    trustedUsedCount: 310,
  },
  lastPublish: {
    schemaMode: 'dashboard',
    publishVersion: '20261209-140000-old1',
    publishedAt: '2026-12-09T14:00:00+08:00',
    operator: 'admin',
    workTablesVersion: 'ver-old-1',
    dashboardTablesVersion: 'dash-1',
    workPriceRows: 12000,
    dashboardPriceRows: 4500,
    collapsedVersions: 7500,
    invalidSkipped: 10,
    trustedUsedCount: 300,
  },
};

describe('PublishDashboardModal · 发布到看板弹层与双端页头门控', () => {
  it('展示收敛统计、未发布提醒并支持一键发布、预检待发布看板与导出 ZIP', async () => {
    fetchStatusMock.mockResolvedValue(SAMPLE_STATUS);
    publishMock.mockResolvedValue({
      ok: true,
      targetKind: 'csv',
      targetLabel: '/tmp/PriceAgent-Dashboard/data',
      manifest: {
        ...SAMPLE_STATUS.lastPublish,
        publishVersion: '20261209-150000-new2',
        workTablesVersion: 'ver-new-2',
        dashboardPriceRows: 4560,
      },
    });
    exportZipMock.mockResolvedValue({ filename: 'PriceAgent-Dashboard-Data-20261209-1500.zip' });
    const onPreviewDraft = vi.fn();
    const onPublished = vi.fn();

    render(
      <AntdApp>
        <PublishDashboardModal open onClose={() => undefined} onPreviewDraft={onPreviewDraft} onPublished={onPublished} />
      </AntdApp>,
    );

    await waitFor(() => {
      expect(screen.getByText('工作表有待发布改动')).toBeTruthy();
    });
    expect(getUnpublishedChanges()).toBe(true);
    const text = document.body.textContent ?? '';
    expect(text).toContain('12,340 行');
    expect(text).toContain('4,560 行');
    expect(text).toContain('7,780 条');
    expect(text).toContain('310 组');
    expect(text).toContain('30 列');

    fireEvent.click(screen.getByTestId('publish-preview-draft-btn'));
    expect(onPreviewDraft).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('publish-confirm-btn'));
    await waitFor(() => {
      expect(publishMock).toHaveBeenCalledWith('auto', { expectedVersion: 'working-preview-2' });
      expect(screen.getByTestId('publish-modal-success')).toBeTruthy();
    });
    expect(onPublished).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('publish-export-zip-btn'));
    await waitFor(() => {
      expect(exportZipMock).toHaveBeenCalledTimes(1);
    });
  });

  it('状态失效、读取失败和版本冲突后不能继续用旧预览发布', async () => {
    fetchStatusMock.mockResolvedValueOnce(SAMPLE_STATUS)
      .mockRejectedValueOnce(new Error('状态读取失败'))
      .mockResolvedValueOnce({ ...SAMPLE_STATUS, tablesVersion: 'latest' });
    publishMock.mockRejectedValueOnce(Object.assign(new Error('版本冲突'), { status: 409 }))
      .mockResolvedValueOnce({ ok: true, manifest: { dashboardPriceRows: 4560 } });
    render(<AntdApp><PublishDashboardModal open onClose={vi.fn()} /></AntdApp>);
    await screen.findByText('工作表有待发布改动');
    const confirm = screen.getByTestId('publish-confirm-btn') as HTMLButtonElement;
    fireEvent.click(confirm);
    await screen.findByTestId('publish-modal-error');
    expect(confirm.disabled).toBe(true);
    fireEvent.click(screen.getByText('刷新状态'));
    await screen.findByText('状态读取失败');
    expect(confirm.disabled).toBe(true);
    fireEvent.click(confirm);
    expect(publishMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('刷新状态'));
    await waitFor(() => expect(confirm.disabled).toBe(false));
    fireEvent.click(confirm);
    await waitFor(() => expect(publishMock).toHaveBeenLastCalledWith('auto', { expectedVersion: 'latest' }));
  });

  it('dashboard 模式隐藏管理与预检入口；full 与 datatool 模式按未发布状态显示提示并在发布后清零', async () => {
    noteServerAppMode('dashboard');
    noteUnpublishedChanges(true);
    render(
      <AntdApp>
        <PageHeader />
      </AntdApp>,
    );
    expect(screen.queryByTestId('header-admin')).toBeNull();
    expect(screen.queryByTestId('header-publish-dashboard')).toBeNull();
    expect(screen.queryByTestId('header-unpublished-pill')).toBeNull();

    cleanup();
    noteServerAppMode('full');
    noteUnpublishedChanges(true);
    render(
      <AntdApp>
        <PageHeader />
      </AntdApp>,
    );
    const pill = screen.getByTestId('header-unpublished-pill');
    expect(pill.textContent).toContain('有待发布改动');

    cleanup();
    noteServerAppMode('datatool');
    noteUnpublishedChanges(true);
    fetchStatusMock.mockResolvedValue(SAMPLE_STATUS);
    const onPreviewDraftInTool = vi.fn();
    render(
      <AntdApp>
        <PageHeader />
        <PublishDashboardModal open onClose={() => undefined} onPreviewDraft={onPreviewDraftInTool} />
      </AntdApp>,
    );
    const pubBtn = screen.getByTestId('header-publish-dashboard');
    expect(pubBtn).toBeTruthy();
    expect(screen.getByTestId('header-publish-dirty-badge').textContent).toBe('待发布');
    expect(screen.queryByTestId('publish-preview-draft-btn')).toBeNull();
    expect(screen.queryByTestId('header-admin')).toBeNull();
    expect(document.body.textContent ?? '').toContain('数据配置与处理中心');

    fetchStatusMock.mockResolvedValue({
      ...SAMPLE_STATUS,
      lastPublish: { ...SAMPLE_STATUS.lastPublish, workTablesVersion: SAMPLE_STATUS.workTablesVersion },
    });
    publishMock.mockResolvedValue({
      ok: true,
      targetKind: 'csv',
      targetLabel: '/tmp/PriceAgent-Dashboard/data',
      manifest: {
        ...SAMPLE_STATUS.lastPublish,
        publishVersion: '20261209-151000-new3',
        workTablesVersion: SAMPLE_STATUS.workTablesVersion,
        dashboardPriceRows: 4560,
      },
    });
    await waitFor(() => expect((screen.getByTestId('publish-confirm-btn') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('publish-confirm-btn'));
    await waitFor(() => {
      expect(publishMock).toHaveBeenCalledWith('auto', { expectedVersion: 'working-preview-2' });
      expect(getUnpublishedChanges()).toBe(false);
    });
  });
});
