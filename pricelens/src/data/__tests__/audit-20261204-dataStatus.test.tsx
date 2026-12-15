// ============================================================
// 2026-12-04 审计修复 E-21 回归：数据状态可见
//  · 回落到内置数据时，页面顶部常驻一条提示，装载到服务器数据后撤下；
//  · 管理台「备份恢复」顶部有「数据状态」：来源 / 版本 / 生成时间 / 销量未进图的行数（含 E-02 的配置对不上）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import DataFallbackNotice from '../../components/DataFallbackNotice';
import BackupsPage from '../../pages/admin/BackupsPage';
import { dataMeta, dimRegion, applyDataPack, type PricelensDataPack } from '../index';
import { noteServerDbHealth, noteServerPackFallback, serverPackFallbackReason } from '../serverPackState';
import { CONFIG_CHANGED_EVENT } from '../../state/lplKeys';
import { builtinPack } from '../../test/builtinPack';

const h = vi.hoisted(() => ({ server: true }));
vi.mock('../serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../serviceMode')>();
  return { ...actual, isServiceMode: () => h.server };
});
vi.mock('../adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../adminApi')>();
  return { ...actual, listBackups: vi.fn(async () => []) };
});

const root = (): HTMLElement => {
  let el = document.getElementById('root');
  if (!el) {
    el = document.createElement('div');
    el.id = 'root';
    document.body.append(el);
  }
  return el;
};

beforeEach(() => {
  vi.clearAllMocks();
  root().style.paddingTop = '';
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: false, media: query, onchange: null,
      addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    })),
  });
});
afterEach(() => {
  cleanup();
  noteServerPackFallback(null);
  noteServerDbHealth(null);
});

describe('E-21 回落到内置数据的提示', () => {
  it('没有回落：不渲染任何东西，根容器不让位', () => {
    noteServerPackFallback(null);
    const { container } = render(<DataFallbackNotice />);
    expect(container.firstChild).toBeNull();
    expect(root().style.paddingTop).toBe('');
  });

  it('服务器包被拒收（invalid）：顶部提示「服务器数据包校验未通过」，根容器让出横幅的高度', () => {
    noteServerPackFallback('invalid');
    render(<DataFallbackNotice />);
    const notice = screen.getByTestId('data-fallback-notice');
    expect(notice.textContent).toContain('服务器数据包校验未通过，当前显示的是内置数据');
    // jsdom 没有布局：高度恒为 0，这里只验证「让位值 = 横幅实测高度」这条线是通的
    expect(root().style.paddingTop).toBe('0px');
  });

  it('没取到服务器包（error）：同样提示', () => {
    noteServerPackFallback('error');
    render(<DataFallbackNotice />);
    expect(screen.getByTestId('data-fallback-notice').textContent).toContain('没有取到服务器数据，当前显示的是内置数据');
  });

  it('之后装载到服务器数据：横幅撤下、让位还原', () => {
    noteServerPackFallback('rebuilding');
    render(<DataFallbackNotice />);
    expect(screen.getByTestId('data-fallback-notice').textContent).toContain('服务器数据正在重建');
    const applied = applyDataPack(builtinPack({ generatedAt: '2026-12-04T01:00:00.000Z' }) as PricelensDataPack);
    expect(applied.ok).toBe(true);
    expect(dataMeta().source).toBe('server');
    act(() => {
      window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
    });
    expect(screen.queryByTestId('data-fallback-notice')).toBeNull();
    expect(root().style.paddingTop).toBe('');
  });

  it('运行期 MySQL 断连（dbHealth.ok=false）：立即在顶部展示恢复指引，恢复后自动消失', () => {
    noteServerPackFallback(null);
    noteServerDbHealth({ ok: false, hint: 'MySQL 数据库连接中断，请重启内置 MySQL 服务。' });
    render(<DataFallbackNotice />);
    expect(screen.getByTestId('data-fallback-notice').textContent).toContain('MySQL 数据库连接中断');
    expect(screen.getByTestId('data-fallback-retry')).toBeTruthy();

    noteServerDbHealth({ ok: true, hint: null });
    act(() => {
      window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
    });
    expect(screen.queryByTestId('data-fallback-notice')).toBeNull();
  });
});

describe('E-21 / E-02 管理台「数据状态」', () => {
  it('服务器版：列出数据来源、版本、生成时间与销量未进图的行数', () => {
    h.server = true;
    const meta = dataMeta();
    render(
      <AntdApp>
        <BackupsPage canEdit={false} />
      </AntdApp>,
    );
    const card = screen.getByTestId('admin-data-status');
    expect(within(card).getByText('数据状态')).toBeTruthy();
    expect(within(card).getByText(meta.source === 'server' ? '服务器数据' : '内置数据')).toBeTruthy();
    const version = meta.tablesVersion ? meta.tablesVersion.slice(0, 8) : '—';
    expect(within(card).getByText(version)).toBeTruthy();
    const labels = ['销量表 · 型号或国家对不上', '销量表 · 配置对不上', '销量表 · 期间非法'];
    const values = [meta.salesUnmatched, meta.salesConfigUnmatched, meta.salesSkipped];
    labels.forEach((label, i) => {
      const cell = within(card).getByText(label).parentElement!;
      expect(cell.textContent).toBe(`${label}${values[i].toLocaleString('en-US')}`);
    });
    const issues = values.reduce((a, b) => a + b, 0);
    if (issues > 0) expect(card.textContent).toContain(`销量表有 ${issues.toLocaleString('en-US')} 行未进图`);
    else expect(card.textContent).not.toContain('未进图');
    // 维表没被这一步动过
    expect(dimRegion.length).toBeGreaterThan(0);
  });

  it('静态版：不列数据来源（顶部已有静态只读说明，同一句话不出现两遍）', () => {
    h.server = false;
    render(
      <AntdApp>
        <BackupsPage canEdit={false} />
      </AntdApp>,
    );
    const card = screen.getByTestId('admin-data-status');
    expect(within(card).queryByText('数据来源')).toBeNull();
    expect(within(card).getByText('销量表 · 配置对不上')).toBeTruthy();
  });
});
