// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import OpsWorkbenchPage, * as OpsWorkbenchPageModule from '../OpsWorkbenchPage';
import ProductTreeDrawer from '../ProductTreeDrawer';
import WebSidePane from '../WebSidePane';
import * as opsApi from '../opsApi';
import { OPS_INDUSTRY_COLUMNS, readOpsSpecInput, shortUrl } from '../opsConfig';
import { AdminApiError, apiErrorText } from '../../../data/adminApi';
import * as roleMod from '../../../access/role';
import * as serviceMode from '../../../data/serviceMode';
import { PageProvider } from '../../../state/PageContext';
import { FiltersProvider } from '../../../state/FiltersContext';

const SAMPLE_PRE_VIEW: opsApi.OpsPreLinksView = {
  collectionWeek: '2026W51',
  cc: 'MY',
  industry: '手机',
  countries: [
    { code: 'MY', name: '马来西亚', defaultPlatform: 'Shopee' },
    { code: 'SA', name: '沙特', defaultPlatform: 'Amazon' },
  ],
  platforms: ['Shopee', 'Lazada', '官网'],
  columns: [
    { slot: '配置1', key: 'c1', label: 'ROM+RAM', required: true, freeText: false, presets: ['8+256GB', '12+256GB', '12+512GB'] },
    { slot: '配置2', key: 'c2', label: '网络制式', required: false, freeText: false, presets: ['4G', '5G'] },
    { slot: '配置5', key: 'c5', label: '颜色', required: false, freeText: true, presets: [] },
  ],
  attrOptions: { c1: ['8+256GB', '12+256GB', '12+512GB'], c2: ['4G', '5G'], c5: [] },
  rows: [
    {
      rowId: 'L0000001',
      cc: 'MY',
      industry: '手机',
      brand: 'HUAWEI',
      series: 'Pura',
      model: 'Pura 90s Pro',
      displayName: 'Pura 90s Pro',
      c1: '12+512GB',
      c2: '',
      c3: '',
      c4: '',
      c5: '',
      platform: 'Shopee',
      shop: '',
      url: 'https://shopee.com.my/HUAWEI-Pura-90s-Pro',
      salesStatus: '在售',
      linkSource: '人工',
      note: '',
      postHint: null,
    },
    {
      rowId: 'L0000002',
      cc: 'MY',
      industry: '手机',
      brand: 'HUAWEI',
      series: 'Pura',
      model: 'Pura 90s Pro',
      displayName: 'Pura 90s Pro',
      c1: '12+512GB',
      c2: '',
      c3: '',
      c4: '',
      c5: '',
      platform: 'Lazada',
      shop: '',
      url: 'https://www.lazada.com.my/products/pura-90s-pro-256gb',
      salesStatus: '在售',
      linkSource: '人工',
      note: '',
      postHint: {
        postId: 'Q0000001',
        week: '2026W51',
        issueType: '需换链',
        summary: '页面为 256GB，与目标 512GB 不符',
        url: 'https://www.lazada.com.my/products/pura-90s-pro-256gb',
      },
    },
    {
      rowId: 'L0000003',
      cc: 'MY',
      industry: '手机',
      brand: 'HUAWEI',
      series: 'Pura',
      model: 'Pura 90s Pro',
      displayName: 'Pura 90s Pro',
      c1: '12+256GB',
      c2: '',
      c3: '',
      c4: '',
      c5: '',
      platform: 'Shopee',
      shop: '',
      url: 'https://shopee.com.my/HUAWEI-Pura-90s-Pro-256',
      salesStatus: '在售',
      linkSource: '人工',
      note: '',
      postHint: null,
    },
  ],
  publicTree: [
    {
      brand: 'SAMSUNG',
      series: 'Galaxy A',
      model: 'Galaxy A07',
      displayName: 'Galaxy A07',
      configs: [{ c1: '8+256GB', c2: '4G', c3: '', c4: '', c5: '' }],
      defaultConfig: { c1: '8+256GB', c2: '4G', c3: '', c4: '', c5: '' },
      existingCount: 0,
    },
  ],
  postOpenCount: 1,
  pendingProposalCount: 0,
};

const SAMPLE_POST_VIEW: opsApi.OpsPostReviewView = {
  cc: 'MY',
  week: '2026W51',
  weeks: ['2026W51'],
  status: '待确认',
  countries: SAMPLE_PRE_VIEW.countries,
  counts: { all: 1, 需换链: 1, 缺货: 0, 异常价: 0 },
  openTotal: 1,
  doneTotal: 0,
  badgeCount: 1,
  items: [
    {
      rowId: 'Q0000001',
      week: '2026W51',
      cc: 'MY',
      industry: '手机',
      platform: 'Lazada',
      brand: 'HUAWEI',
      series: 'Pura',
      model: 'Pura 90s Pro',
      displayName: 'Pura 90s Pro',
      c1: '12+512GB',
      c2: '',
      c3: '',
      c4: '',
      c5: '',
      specText: '12+512GB',
      issueType: '需换链',
      summary: '页面为 256GB，与目标 512GB 不符',
      url: 'https://www.lazada.com.my/products/pura-90s-pro-256gb',
      screenshot: '',
      status: '待确认',
      resolution: '',
      newUrl: '',
      resolvedBy: '',
      resolvedAt: '',
      note: '',
      preLinkId: 'L0000002',
      preLinkUrl: 'https://www.lazada.com.my/products/pura-90s-pro-256gb',
      preLinkShop: '1P',
    },
  ],
};

function renderWorkbench() {
  return render(
    <AntdApp>
      <PageProvider>
        <FiltersProvider>
          <OpsWorkbenchPage />
        </FiltersProvider>
      </PageProvider>
    </AntdApp>,
  );
}

async function choosePlatformStatus(target: string, action: string) {
  fireEvent.click(screen.getByRole('button', { name: `${target} 平台状态操作` }));
  fireEvent.click(await screen.findByRole('menuitem', { name: action }));
}

async function renderPostSideWithDraft(draft: string): Promise<HTMLInputElement> {
  window.history.replaceState(null, '', '/?p=ops&tab=post&cc=MY');
  renderWorkbench();
  const row = await screen.findByTestId('post-leaf-Q0000001');
  fireEvent.click(within(row).getByTestId('post-open-side-Q0000001'));
  const input = await screen.findByTestId('ops-backfill-url-input') as HTMLInputElement;
  fireEvent.change(input, { target: { value: draft } });
  return input;
}

function rectOf(width: number): DOMRect {
  return {
    width,
    height: 800,
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: width,
    bottom: 800,
    toJSON: () => ({}),
  } as DOMRect;
}

describe('国家运营工作台（产品与链接宽表 + 采后确认）', () => {
  afterEach(() => cleanup());
  beforeEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/?p=ops&tab=pre&cc=MY&ind=%E6%89%8B%E6%9C%BA');
    vi.spyOn(serviceMode, 'isServiceMode').mockReturnValue(true);
    vi.spyOn(roleMod, 'useRole').mockReturnValue('admin');
    vi.spyOn(roleMod, 'canEditConfig').mockReturnValue(true);
    vi.spyOn(opsApi, 'fetchOpsSummary').mockResolvedValue({
      countries: SAMPLE_PRE_VIEW.countries,
      industries: ['手机', '平板', '穿戴', '音频', 'PC', 'IoT'],
      postOpenTotal: 1,
      postOpenForCountry: 1,
      pendingProposalCount: 0,
    });
    vi.spyOn(opsApi, 'fetchPreLinks').mockResolvedValue(SAMPLE_PRE_VIEW);
    vi.spyOn(opsApi, 'fetchPostReview').mockResolvedValue(SAMPLE_POST_VIEW);
    vi.spyOn(opsApi, 'addOpsPlatform').mockResolvedValue({
      ok: true,
      cc: 'MY',
      industry: '手机',
      platform: 'TikTok Shop',
      platforms: ['Shopee', 'Lazada', '官网', 'TikTok Shop'],
    });
    vi.spyOn(opsApi, 'savePreLinks').mockResolvedValue({
      ok: true,
      savedLinks: 1,
      deletedLinks: 0,
      addedToTree: true,
      proposalCreated: false,
    });
    vi.spyOn(opsApi, 'resolvePostReview').mockResolvedValue({
      ok: true,
      rowId: 'Q0000001',
      status: '已处理',
      resolution: '已回填新链',
      syncedLinkId: 'L0000002',
    });
  });

  it('采前与采后使用统一国家选择器，全部国家只出现在管理员的采后菜单', async () => {
    renderWorkbench();
    await screen.findByTestId('ops-pre-table');
    const open = async (id: string) => {
      const trigger = await screen.findByTestId(id);
      fireEvent.mouseDown(within(trigger).getByRole('combobox'));
      return screen.findByTestId('country-cascader-dropdown');
    };
    expect(document.title).toBe('PriceAgent · 产品与链接 · 马来西亚');
    expect((await open('ops-country-select')).textContent).not.toContain('全部国家');
    expect(screen.getByTestId('ops-pre-toolbar').querySelector('select')).toBeNull();
    fireEvent.click(screen.getByTestId('header-nav-ops-post'));
    await screen.findByTestId('post-leaf-Q0000001');
    expect(screen.getByTestId('ops-post-toolbar').querySelector('select')).toBeNull();
    expect(document.title).toBe('PriceAgent · 采后确认 · 马来西亚');
    const post = await open('ops-post-country-select');
    fireEvent.click(within(post).getByText('全部国家'));
    await waitFor(() => expect(opsApi.fetchPostReview).toHaveBeenCalledWith(expect.objectContaining({ cc: 'ALL' })));
  });

  it('切换产业读取失败时旧表不可编辑，重试后只展示新产业', async () => {
    renderWorkbench();
    await screen.findByTestId('pre-url-cell-L0000001');
    vi.mocked(opsApi.fetchPreLinks).mockRejectedValueOnce(new Error('读取失败'))
      .mockResolvedValueOnce({ ...SAMPLE_PRE_VIEW, industry: '音频', rows: [] });
    fireEvent.click(screen.getByTestId('ops-ind-音频'));
    const reload = await screen.findByRole('button', { name: '重试' });
    expect(screen.queryByTestId('pre-url-cell-L0000001')).toBeNull();
    expect((screen.getByTestId('ops-open-tree-drawer') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(reload);
    await screen.findByTestId('ops-pre-table');
    expect(screen.queryByTestId('pre-url-cell-L0000001')).toBeNull();
    expect(opsApi.fetchPreLinks).toHaveBeenLastCalledWith('MY', '音频');
  });

  it('已处理请求失败后不会把待确认记录当成已处理，重试沿用已选周与状态', async () => {
    window.history.replaceState(null, '', '/?p=ops&tab=post&cc=MY');
    renderWorkbench();
    await screen.findByTestId('post-leaf-Q0000001');
    vi.mocked(opsApi.fetchPostReview).mockRejectedValueOnce(new Error('读取失败'))
      .mockResolvedValueOnce({ ...SAMPLE_POST_VIEW, status: '已处理', items: [] });
    fireEvent.click(screen.getByTestId('ops-post-status-done'));
    const reload = await screen.findByRole('button', { name: '重试' });
    expect(screen.queryByTestId('post-leaf-Q0000001')).toBeNull();
    fireEvent.click(reload);
    await screen.findByTestId('ops-post-table');
    expect(opsApi.fetchPostReview).toHaveBeenLastCalledWith({ cc: 'MY', week: '2026W51', status: '已处理' });
  });

  it('采后导入使用文件实际的国家和周次重新定位，同一批上传不再显示新增', async () => {
    window.history.replaceState(null, '', '/?p=ops&tab=post&cc=MY');
    vi.spyOn(opsApi, 'importPostReviewFile').mockResolvedValue({
      ok: true, imported: 1, sheets: ['结果'], skippedTechnical: 0, skippedIncomplete: 0,
      countries: ['SA'], weeks: ['2026W50'], summary: { new: 0, update: 0, unchanged: 1 },
    });
    const view = renderWorkbench();
    await screen.findByTestId('post-leaf-Q0000001');
    vi.mocked(opsApi.fetchPostReview).mockResolvedValue({ ...SAMPLE_POST_VIEW, cc: 'SA', week: '2026W50', items: [] });
    const file = new File(['test'], 'returns.csv');
    fireEvent.change(view.container.querySelector('input[type=file]:not([data-testid])')!, { target: { files: [file] } });
    await waitFor(() => expect(opsApi.fetchPostReview).toHaveBeenLastCalledWith({ cc: 'SA', week: '2026W50', status: '待确认' }));
    expect(document.title).toContain('沙特');
    await screen.findByText('新增 0 条，更新 0 条，未变 1 条');
  });

  it('空网址占位和后续已采到的报价只在导入结果中计数', async () => {
    window.history.replaceState(null, '', '/?p=ops&tab=post&cc=MY');
    vi.spyOn(opsApi, 'importPostReviewFile').mockResolvedValue({
      ok: true, imported: 0, sheets: ['未入全量_具体原因'], skippedTechnical: 2, skippedIncomplete: 0,
      skippedPlaceholders: 4, skippedSuperseded: 1, summary: { new: 0, update: 0, unchanged: 0 },
    });
    const view = renderWorkbench();
    await screen.findByTestId('post-leaf-Q0000001');
    const file = new File(['test'], 'returns.xlsx');
    fireEvent.change(view.container.querySelector('input[type=file]:not([data-testid])')!, { target: { files: [file] } });
    await screen.findByText('没有新增采后记录，跳过空链接占位 4 行，过滤技术重试 2 行，1 行已有后续报价');
  });

  it('管理员选择全部国家时，导入不沿用采前页国家补空值', async () => {
    window.history.replaceState(null, '', '/?p=ops&tab=post&cc=ALL');
    vi.mocked(opsApi.fetchPostReview).mockResolvedValue({ ...SAMPLE_POST_VIEW, cc: 'ALL', tablesVersion: 'post-all-version' });
    const upload = vi.spyOn(opsApi, 'importPostReviewFile').mockResolvedValue({
      ok: true, imported: 1, sheets: ['结果'], skippedTechnical: 0, skippedIncomplete: 0,
    });
    const view = renderWorkbench();
    await screen.findByTestId('post-leaf-Q0000001');
    const file = new File(['test'], 'returns.csv');
    fireEvent.change(view.container.querySelector('input[type=file]:not([data-testid])')!, { target: { files: [file] } });
    await waitFor(() => expect(upload).toHaveBeenCalledWith(file, 'ALL', '2026W51', 'post-all-version'));
  });

  it('同一渠道只有一个编辑入口，五个配置位置分别参与分组', async () => {
    const a = SAMPLE_PRE_VIEW.rows[0];
    const b = { ...a, rowId: 'L902', c5: 'Gold', url: 'https://www.liverpool.com.mx/1191389946?skuid=1191389961',
      weekPrice: { currency: 'MYR', low: '202', high: '202' } };
    vi.mocked(opsApi.fetchPreLinks).mockResolvedValue({ ...SAMPLE_PRE_VIEW, platforms: ['Shopee'], rows: [b, a] });
    renderWorkbench();
    const main = await screen.findByTestId('pre-url-cell-L0000001');
    const other = screen.getByTestId('pre-url-cell-L902');
    expect(main.closest('tr')).not.toBe(other.closest('tr'));
    expect(screen.getAllByTestId('pre-col-platform-Shopee')).toHaveLength(1);
    expect(within(other).getByRole('link').textContent).toContain('1191389961');
    expect(within(other).getByRole('link').getAttribute('href')).toBe(b.url);
    expect(other.closest('tr')!.textContent).toContain('MYR 202');
    expect(main.closest('tr')!.textContent).not.toContain('MYR 202');
    fireEvent.click(within(other).getByRole('button', { name: /Shopee 商品链接/ }));
    const editor = screen.getByTestId('pre-url-input-L902');
    fireEvent.change(editor, { target: { value: 'https://example.org/gold' } });
    fireEvent.keyDown(editor, { key: 'Enter' });
    await waitFor(() => expect(opsApi.savePreLinks).toHaveBeenCalledWith(expect.objectContaining({
      upserts: [expect.objectContaining({ rowId: 'L902', c5: 'Gold', platform: 'Shopee', url: 'https://example.org/gold' })],
    })));
    fireEvent.change(screen.getByTestId('ops-pre-search'), { target: { value: 'gold' } });
    expect(screen.getByTestId('pre-url-cell-L902')).toBeTruthy();
    expect(screen.queryByTestId('pre-url-cell-L0000001')).toBeNull();
  });

  it('操作菜单不提供选款和第二条链接，拒绝粘贴多行地址', async () => {
    const row = SAMPLE_PRE_VIEW.rows[0];
    vi.mocked(opsApi.fetchPreLinks).mockResolvedValue({ ...SAMPLE_PRE_VIEW, rows: [row], platforms: ['Shopee'] });
    renderWorkbench();
    const table = await screen.findByTestId('ops-pre-table');
    expect(table.querySelector('thead')!.textContent).not.toContain('选款');
    fireEvent.click(within(table).getByRole('button', { name: /平台状态操作/ }));
    await screen.findByText('Shopee 标记无售');
    expect(screen.queryByText(/再加一条|新增选款|修改选款/)).toBeNull();
    fireEvent.click(screen.getByTestId('pre-edit-url-L0000001'));
    const input = screen.getByTestId('pre-url-input-L0000001');
    expect(fireEvent.paste(input, { clipboardData: { getData: () => 'https://a.example/1\nhttps://a.example/2' } })).toBe(false);
    expect((input as HTMLInputElement).value).toBe(row.url);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(opsApi.savePreLinks).not.toHaveBeenCalled();
  });

  it('国家运营角色的采后选择器不显示全部国家', async () => {
    vi.mocked(roleMod.useRole).mockReturnValue('operator');
    window.history.replaceState(null, '', '/?p=ops&tab=post&cc=MY');
    renderWorkbench();
    await screen.findByTestId('post-leaf-Q0000001');
    fireEvent.mouseDown(within(screen.getByTestId('ops-post-country-select')).getByRole('combobox'));
    expect((await screen.findByTestId('country-cascader-dropdown')).textContent).not.toContain('全部国家');
  });

  it('新增与表内编辑直接输入，按完整规格查重，Esc 取消且不保存', async () => {
    renderWorkbench();
    const model = await screen.findByTestId('pre-model-Pura 90s Pro');
    fireEvent.click(screen.getByLabelText('Pura 90s Pro ROM+RAM 12+512GB'));
    const editor = screen.getByRole('textbox', { name: 'Pura 90s Pro ROM+RAM' });
    expect(editor.hasAttribute('list')).toBe(false);
    fireEvent.change(editor, { target: { value: '8GB+256GB' } });
    fireEvent.keyDown(editor, { key: 'Escape' });
    expect(opsApi.savePreLinks).not.toHaveBeenCalled();
    fireEvent.click(within(model).getByRole('button', { name: /新增规格/ }));
    const input = screen.getByTestId('ops-create-c1');
    expect(input.closest('form')!.querySelector('select, datalist, input[list]')).toBeNull();
    const save = screen.getByTestId('ops-create-product-submit') as HTMLButtonElement;
    fireEvent.change(input, { target: { value: '12GB + 512gb' } });
    expect(save.disabled).toBe(true);
    expect(save.textContent).toContain('已在清单中');
    fireEvent.change(input, { target: { value: '12+' } });
    expect(save.disabled).toBe(true);
    fireEvent.change(input, { target: { value: '16GB + 1TB' } });
    fireEvent.change(screen.getByTestId('ops-create-c2'), { target: { value: '5g' } });
    fireEvent.click(save);
    await waitFor(() => expect(opsApi.savePreLinks).toHaveBeenCalledWith(expect.objectContaining({
      upserts: [expect.objectContaining({ c1: '16+1TB', c2: '5G' })],
    })));
  });

  it('按产业规范化录入值，内存与存储成对保留', () => {
    const [memory, network] = OPS_INDUSTRY_COLUMNS.手机;
    for (const example of ['8GB + 256GB', '8+256', '8＋256g']) {
      expect(readOpsSpecInput(memory, example)).toMatchObject({ value: '8+256GB', error: '' });
    }
    expect(readOpsSpecInput(memory, '512g').value).toBe('512GB');
    expect(readOpsSpecInput(memory, '8GB +').error).toBeTruthy();
    expect(readOpsSpecInput(network, '').error).toBe('');
    expect(readOpsSpecInput(OPS_INDUSTRY_COLUMNS.穿戴[0], '46 mm').value).toBe('46mm');
    expect(readOpsSpecInput(OPS_INDUSTRY_COLUMNS.平板[1], 'wi-fi').value).toBe('WiFi');
    expect(readOpsSpecInput(OPS_INDUSTRY_COLUMNS.PC[1], ' Core Ultra 7 ').value).toBe('Core Ultra 7');
  });

  it('以各平台独立列宽表 + 合并单元格渲染采前表（无系列无店铺无审核），支持表头新增平台与单元格直改链接', async () => {
    renderWorkbench();
    const table = await screen.findByTestId('ops-pre-table');
    const thead = table.querySelector('thead')!;
    expect(thead.textContent).not.toContain('品牌');
    expect(thead.textContent).toContain('产品名称');
    expect(thead.textContent).toContain('ROM+RAM');
    expect(thead.textContent).not.toContain('网络制式');
    expect(thead.textContent).not.toContain('颜色');
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    fireEvent.click(await screen.findByText('显示全部规格列'));
    expect(thead.textContent).toContain('网络制式');
    expect(thead.textContent).toContain('颜色');
    // 各平台作为独立列而非行
    expect(screen.getByTestId('pre-col-platform-Shopee').textContent).toBe('Shopee');
    expect(screen.getByTestId('pre-col-platform-Lazada').textContent).toBe('Lazada');
    expect(screen.getByTestId('pre-col-platform-官网').textContent).toBe('官网');
    // 不暴露系列、店铺与底层配置1..5，且无任何待审提议/审核入口
    for (const bad of ['系列', '店铺', '配置1', '配置2', '配置3', '配置4', '配置5']) {
      expect(thead.textContent).not.toContain(bad);
    }
    expect(screen.queryByTestId('ops-proposals-btn')).toBeNull();
    expect(document.body.textContent).not.toContain('待审提议');

    // 同产品两个规格（12+256GB、12+512GB）品牌横跨整组，产品名称纵向合并，而 Shopee + Lazada 横向并排在同 SKU 行
    const heading = screen.getByTestId('pre-brand-HUAWEI');
    expect(heading.getAttribute('scope')).toBe('rowgroup');
    expect(heading.getAttribute('colspan')).toBe(String(thead.querySelectorAll('th').length));
    expect(heading.textContent).toContain('1 款产品');
    expect(screen.getByTestId('pre-model-Pura 90s Pro').getAttribute('rowspan')).toBe('2');

    // 表头「+ 新增平台」新增一列
    fireEvent.click(screen.getByTestId('ops-add-platform-trigger'));
    const platInput = screen.getByTestId('ops-add-platform-input') as HTMLInputElement;
    fireEvent.change(platInput, { target: { value: 'TikTok Shop' } });
    fireEvent.keyDown(platInput, { key: 'Enter' });
    await waitFor(() => {
      expect(opsApi.addOpsPlatform).toHaveBeenCalledWith({
        cc: 'MY',
        industry: '手机',
        platform: 'TikTok Shop',
      });
    });

    // 链接格只放网址与常驻铅笔，真实周次与问题进入独立采集列。
    const shopeeCell = screen.getByTestId('pre-url-cell-L0000001');
    const lazadaCell = screen.getByTestId('pre-url-cell-L0000002');
    const collectionCell = screen.getByTestId('pre-collection-cell-L0000001');
    expect(shopeeCell.textContent).not.toContain('需换链');
    expect(lazadaCell.textContent).not.toContain('需换链');
    expect(thead.textContent).toContain('上周采集2026W51');
    expect(collectionCell.textContent).toContain('链接不符');
    expect(collectionCell.textContent).not.toContain('条');
    expect(screen.getByTestId('ops-pre-toolbar').textContent).not.toMatch(/待确认|未核实|看提示/);

    // 只有铅笔进入就地编辑，不弹出侧边栏。
    fireEvent.click(screen.getByTestId('pre-edit-url-L0000001'));
    expect(screen.queryByTestId('ops-web-side-pane')).toBeNull();
    const inlineInput = screen.getByTestId('pre-url-input-L0000001') as HTMLInputElement;
    fireEvent.change(inlineInput, { target: { value: 'https://shopee.com.my/HUAWEI-Pura-90s-Pro-v2' } });
    fireEvent.keyDown(inlineInput, { key: 'Enter' });
    await waitFor(() => {
      expect(opsApi.savePreLinks).toHaveBeenCalledWith(
        expect.objectContaining({
          upserts: expect.arrayContaining([
            expect.objectContaining({
              rowId: 'L0000001',
              platform: 'Shopee',
              url: 'https://shopee.com.my/HUAWEI-Pura-90s-Pro-v2',
              salesStatus: '在售',
            }),
          ]),
        }),
      );
    });

    // 工具栏一键暴露「导入表格」「导出给采集方」「+ 新增产品」
    expect(screen.getByTestId('ops-pre-import-btn')).toBeTruthy();
    expect(screen.getByTestId('ops-pre-export-btn')).toBeTruthy();
    expect(screen.getByTestId('ops-open-tree-drawer')).toBeTruthy();
    expect(screen.getByTestId('ops-table-add-product-row')).toBeTruthy();

    // 点击「导入表格」弹出支持增量合并与覆盖替换的模式弹窗
    fireEvent.click(screen.getByTestId('ops-pre-import-btn'));
    const impModal = await screen.findByTestId('ops-import-modal');
    expect(impModal.textContent).toContain('只更新本国改过的网址');
    const options = within(impModal).getByText('其他表格的导入方式');
    expect(options.closest('details')?.open).toBe(false);
    fireEvent.click(options);
    expect(options.closest('details')?.open).toBe(true);
    expect(impModal.textContent).toContain('增量更新与补充');
    expect(impModal.textContent).toContain('按表格覆盖替换');
  });

  it('点击独立采集列的真实周次问题直跳采后确认并高亮目标行，回填与操作拆列', async () => {
    renderWorkbench();
    const collectionCell = await screen.findByTestId('pre-collection-cell-L0000001');
    fireEvent.click(within(collectionCell).getByRole('button', { name: 'Lazada 2026W51 链接不符，查看采后记录' }));

    const postTable = await screen.findByTestId('ops-post-table');
    const postThead = postTable.querySelector('thead')!;
    expect(postThead.textContent).not.toContain('品牌');
    expect(screen.getByTestId('post-brand-HUAWEI').getAttribute('colspan')).toBe('8');
    expect(postThead.textContent).toContain('新链接回填');
    expect(postThead.textContent).toContain('操作');
    expect(postThead.textContent).not.toContain('新链接回填 / 处理');
    expect(postThead.textContent).toContain('产品名称');
    expect(postThead.textContent).toContain('平台');
    expect(postThead.textContent).not.toContain('系列');
    expect(screen.queryByTestId('ops-web-side-pane')).toBeNull();

    await waitFor(() => {
      expect(opsApi.fetchPostReview).toHaveBeenCalledWith(
        expect.objectContaining({ cc: 'MY', week: '2026W51', status: '待确认' }),
      );
      expect(screen.getByTestId('post-leaf-Q0000001').className).toContain('row-active');
    });

    const postLeaf = screen.getByTestId('post-leaf-Q0000001');
    expect(within(postLeaf).getByRole('button', { name: '维持原链' })).toBeTruthy();
    expect(within(postLeaf).getByRole('button', { name: '标记无售' })).toBeTruthy();

    const inlineUrlInput = screen.getByRole('textbox', { name: 'Pura 90s Pro 12+512GB Lazada 新链接' }) as HTMLInputElement;
    expect(inlineUrlInput.closest('td')?.textContent).not.toContain('维持原链');
    fireEvent.change(inlineUrlInput, { target: { value: 'https://www.lazada.com.my/products/pura-90s-pro-512gb-new' } });
    fireEvent.keyDown(inlineUrlInput, { key: 'Enter' });

    await waitFor(() => {
      expect(opsApi.resolvePostReview).toHaveBeenCalledWith(
        expect.objectContaining({
          rowId: 'Q0000001',
          action: 'backfill_url',
          newUrl: 'https://www.lazada.com.my/products/pura-90s-pro-512gb-new',
        }),
      );
    });
  });

  it('新增产品从树中直接加入规格，无匹配时预填并新建产品', async () => {
    renderWorkbench();
    await screen.findByTestId('ops-pre-table');

    // 1) 从公共产品树选择加入
    fireEvent.click(screen.getByTestId('ops-open-tree-drawer'));
    const drawerTable = await screen.findByTestId('ops-product-tree');
    expect(screen.queryByTestId('ops-add-product-steps')).toBeNull();
    expect(drawerTable.querySelector('table, input, select')).toBeNull();
    expect(within(drawerTable).getByText('Galaxy A07')).toBeTruthy();
    fireEvent.click(within(drawerTable).getByRole('button', { name: '8+256GB / 4G 加入' }));
    await waitFor(() => {
      expect(opsApi.savePreLinks).toHaveBeenCalledWith(
        expect.objectContaining({
          skipExisting: true,
          upserts: expect.arrayContaining([
            expect.objectContaining({ brand: 'SAMSUNG', model: 'Galaxy A07', c1: '8+256GB', c2: '4G', platform: 'Shopee' }),
          ]),
        }),
      );
    });

    // 2) 搜索不到时预填型号，直写公共产品树
    fireEvent.change(screen.getByTestId('ops-drawer-search'), { target: { value: 'Pura 95 Pro' } });
    const emptyCreateBtn = await screen.findByTestId('ops-drawer-empty-create');
    expect(emptyCreateBtn.textContent).toContain('Pura 95 Pro');
    fireEvent.click(emptyCreateBtn);

    expect((screen.getByTestId('ops-create-model') as HTMLInputElement).value).toBe('Pura 95 Pro');
    fireEvent.change(screen.getByTestId('ops-create-c1'), { target: { value: '12+512GB' } });
    fireEvent.click(screen.getByTestId('ops-create-product-submit'));
    await waitFor(() => {
      expect(opsApi.savePreLinks).toHaveBeenCalledWith(
        expect.objectContaining({
          addToProductTree: expect.objectContaining({ industry: '手机', model: 'Pura 95 Pro', c1: '12+512GB' }),
        }),
      );
    });
  });

  it('同一型号先列小容量，再列 TB 规格，避免按文字把 1TB 排在 256GB 前面', async () => {
    const source = SAMPLE_PRE_VIEW.rows[0];
    vi.mocked(opsApi.fetchPreLinks).mockResolvedValue({
      ...SAMPLE_PRE_VIEW,
      rows: ['12+1TB', '12+256GB', '8+256GB', '12+512GB'].map((c1, i) => (
        { ...source, rowId: `L00002${i}`, c1 }
      )),
    });
    renderWorkbench();
    const table = await screen.findByTestId('ops-pre-table');
    const items = within(table).getAllByTestId(/^pre-sku-/);
    expect(items.map((r) => within(r).getByText(/^[0-9]+\+[0-9]+[TG]B$/).textContent))
      .toEqual(['8+256GB', '12+256GB', '12+512GB', '12+1TB']);
  });

  it('有价的汇总规格保留同周缺货和链接异常的原记录入口，不把整款标为缺货', async () => {
    const [first, second] = SAMPLE_PRE_VIEW.rows;
    const weekPrice = { currency: 'MYR', low: '354', high: '354' };
    vi.mocked(opsApi.fetchPreLinks).mockResolvedValue({
      ...SAMPLE_PRE_VIEW,
      collectionWeek: '2026W51',
      rows: [
        { ...first, weekPrice, weekIssues: ['缺货'],
          postHint: { ...second.postHint!, postId: 'Q0000042', issueType: '缺货', summary: '银色售罄' } },
        { ...second, weekPrice, weekIssues: ['需换链'] },
      ],
    });
    renderWorkbench();
    const table = within(await screen.findByTestId('ops-pre-table'));
    expect(table.getAllByText('MYR 354')).toHaveLength(2);
    expect(table.getByRole('button', { name: /Shopee 2026W51 另有缺货记录/ }).title).toBe('银色售罄');
    expect(table.getByRole('button', { name: /Lazada 2026W51 另有链接异常/ })).toBeTruthy();
    expect(table.queryByText('缺货')).toBeNull();
    expect(table.queryByText('链接不符')).toBeNull();
  });

  it('上周价格和实际结果按平台并列，历史其他周的问题和空白模板不进入默认清单', async () => {
    const hint = SAMPLE_PRE_VIEW.rows[1].postHint!;
    const [first, second, last] = SAMPLE_PRE_VIEW.rows;
    vi.mocked(opsApi.fetchPreLinks).mockResolvedValue({
      ...SAMPLE_PRE_VIEW,
      rows: [
        { ...first, weekPrice: { currency: 'MYR', low: '1560', high: '1599.50' },
          postHint: { ...hint, postId: 'Q0000020', week: '2025W52', issueType: '缺货' } },
        second, { ...last, url: '', weekIssues: ['缺货'] },
        { ...last, rowId: 'L0099999', c1: '8+128GB', c2: '4G', url: '' },
      ],
    });
    renderWorkbench();
    const table = await screen.findByTestId('ops-pre-table');
    expect(within(table).getAllByTestId(/^pre-sku-/)).toHaveLength(2);
    expect(within(table).queryByText(/2025W52/)).toBeNull();
    expect(within(table).getByText('MYR 1,560–1,599.5')).toBeTruthy();
    expect(within(table).getByText('链接不符')).toBeTruthy();
    expect(within(table).getByText('缺货')).toBeTruthy();
    expect(within(table).queryByText('4G')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '全部产品' }));
    expect(within(table).getAllByTestId(/^pre-sku-/)).toHaveLength(3);
    expect(within(table).getByText('4G')).toBeTruthy();
    fireEvent.change(screen.getByTestId('ops-pre-search'), { target: { value: '无匹配型号' } });
    expect(within(table).queryByTestId('pre-brand-HUAWEI')).toBeNull();
  });

  it('按品牌、型号和规格识别已加入，搜索自动展开，表内新增规格保留原品牌和系列', async () => {
    const slots = SAMPLE_PRE_VIEW.publicTree[0].defaultConfig;
    vi.mocked(opsApi.fetchPreLinks).mockResolvedValue({
      ...SAMPLE_PRE_VIEW,
      publicTree: [...SAMPLE_PRE_VIEW.publicTree, {
        ...SAMPLE_PRE_VIEW.publicTree[0], brand: 'HUAWEI', model: 'Pura 90s Pro',
        displayName: 'Pura 90s Pro', series: 'Pura', existingCount: 3,
        configs: [{ ...slots, c1: '12+512GB', c2: '' }, { ...slots, c1: '12+512GB', c2: '5G' }],
      }],
    });
    renderWorkbench();
    const model = await screen.findByTestId('pre-model-Pura 90s Pro');
    fireEvent.click(within(model).getByRole('button', { name: /新增规格/ }));
    expect(screen.getByText('HUAWEI · Pura 90s Pro')).toBeTruthy();
    fireEvent.click(screen.getByText('返回产品树'));
    const tree = screen.getByTestId('ops-product-tree');
    expect(within(tree).getByRole('button', { name: '12+512GB 已加入' }).hasAttribute('disabled')).toBe(true);
    expect(within(tree).getByRole('button', { name: '12+512GB / 5G 加入' }).hasAttribute('disabled')).toBe(false);
    fireEvent.click(within(tree).getByRole('button', { name: /新增规格/ }));
    fireEvent.change(screen.getByTestId('ops-create-c1'), { target: { value: '16+1TB' } });
    fireEvent.click(screen.getByTestId('ops-create-product-submit'));
    await waitFor(() => expect(opsApi.savePreLinks).toHaveBeenCalledWith(expect.objectContaining({
      addToProductTree: expect.objectContaining({
        brand: 'HUAWEI', model: 'Pura 90s Pro', series: 'Pura', c1: '16+1TB',
      }),
    })));
  });

  it('危险协议安全净化 + 单平台单元格「该渠道无售 / 恢复在售」切换', async () => {
    vi.spyOn(opsApi, 'fetchPreLinks').mockResolvedValue({
      ...SAMPLE_PRE_VIEW,
      rows: [
        {
          ...SAMPLE_PRE_VIEW.rows[0],
          rowId: 'L0000099',
          url: 'javascript:alert(1)',
          salesStatus: '该渠道不售',
          note: '',
        },
      ],
    });
    renderWorkbench();
    const naCell = await screen.findByTestId('pre-url-cell-L0000099');
    naCell.querySelectorAll('a[href]').forEach((a) => {
      expect((a.getAttribute('href') || '').toLowerCase()).not.toContain('javascript:');
    });
    expect(naCell.textContent).toContain('该渠道无售');
    expect(within(naCell).getByTestId('pre-edit-url-L0000099')).toBeTruthy();
    await choosePlatformStatus('Pura 90s Pro 12+512GB', 'Shopee 恢复在售');
    await waitFor(() => {
      expect(opsApi.savePreLinks).toHaveBeenCalledWith(
        expect.objectContaining({
          upserts: expect.arrayContaining([
            expect.objectContaining({ rowId: 'L0000099', salesStatus: '在售' }),
          ]),
        }),
      );
    });
  });

  it('标记无售只切换当前平台状态，保留原链接和店铺供恢复', async () => {
    const original = { ...SAMPLE_PRE_VIEW.rows[0], shop: '1P' };
    vi.mocked(opsApi.fetchPreLinks).mockResolvedValue({ ...SAMPLE_PRE_VIEW, rows: [original] });
    renderWorkbench();
    await screen.findByTestId('pre-url-cell-L0000001');
    await choosePlatformStatus('Pura 90s Pro 12+512GB', 'Shopee 标记无售');
    await waitFor(() => {
      expect(opsApi.savePreLinks).toHaveBeenCalledWith(expect.objectContaining({
        upserts: [expect.objectContaining({
          rowId: 'L0000001',
          platform: 'Shopee',
          salesStatus: '该渠道不售',
          url: original.url,
          shop: '1P',
        })],
      }));
    });
  });

  it('无售格不暴露保留链接，人工新链保持无售且恢复在售是独立动作', async () => {
    const retainedUrl = 'https://shopee.com.my/retained-na-link';
    const naRow = {
      ...SAMPLE_PRE_VIEW.rows[0],
      salesStatus: '该渠道不售',
      url: retainedUrl,
      shop: '3P',
    };
    let currentRow = naRow;
    vi.mocked(opsApi.fetchPreLinks).mockImplementation(async () => ({ ...SAMPLE_PRE_VIEW, rows: [currentRow] }));
    vi.mocked(opsApi.savePreLinks).mockImplementation(async (payload) => {
      const patch = payload.upserts?.[0];
      if (patch) currentRow = { ...currentRow, ...patch };
      return { ok: true, savedLinks: 1, deletedLinks: 0, addedToTree: true, proposalCreated: false };
    });
    renderWorkbench();
    const cell = await screen.findByTestId('pre-url-cell-L0000001');
    expect(cell.textContent).toContain('该渠道无售');
    expect(cell.textContent).not.toContain(retainedUrl);
    expect(cell.querySelector('a[href]')).toBeNull();

    fireEvent.click(within(cell).getByTestId('pre-edit-url-L0000001'));
    const editor = screen.getByTestId('pre-url-input-L0000001') as HTMLInputElement;
    expect(editor.value).toBe('');
    const manualUrl = 'https://shopee.com.my/manual-while-na';
    fireEvent.change(editor, { target: { value: manualUrl } });
    fireEvent.keyDown(editor, { key: 'Enter' });
    await waitFor(() => {
      expect(opsApi.savePreLinks).toHaveBeenCalledWith(expect.objectContaining({
        upserts: [expect.objectContaining({
          rowId: 'L0000001', url: manualUrl, shop: '3P', salesStatus: '该渠道不售',
        })],
      }));
    });
    await waitFor(() => expect(screen.queryByTestId('pre-url-input-L0000001')).toBeNull());

    await choosePlatformStatus('Pura 90s Pro 12+512GB', 'Shopee 恢复在售');
    await waitFor(() => {
      expect(opsApi.savePreLinks).toHaveBeenLastCalledWith(expect.objectContaining({
        upserts: [expect.objectContaining({
          rowId: 'L0000001', url: manualUrl, shop: '3P', salesStatus: '在售',
        })],
      }));
    });
  });

  it('无售格直接按 Enter 是明确清链，不把旧值重新带回', async () => {
    const naRow = {
      ...SAMPLE_PRE_VIEW.rows[0],
      salesStatus: '该渠道不售',
      url: 'https://shopee.com.my/retained-before-explicit-clear',
      shop: '3P',
    };
    vi.mocked(opsApi.fetchPreLinks).mockResolvedValue({ ...SAMPLE_PRE_VIEW, rows: [naRow] });
    renderWorkbench();
    const cell = await screen.findByTestId('pre-url-cell-L0000001');
    fireEvent.click(within(cell).getByTestId('pre-edit-url-L0000001'));
    fireEvent.keyDown(screen.getByTestId('pre-url-input-L0000001'), { key: 'Enter' });
    await waitFor(() => {
      expect(opsApi.savePreLinks).toHaveBeenCalledWith(expect.objectContaining({
        upserts: [expect.objectContaining({
          rowId: 'L0000001', url: '', salesStatus: '该渠道不售', linkIntent: 'edit',
        })],
      }));
    });
  });

  it('只读无售格不在悬停文本中暴露保留链接', async () => {
    const naRow = {
      ...SAMPLE_PRE_VIEW.rows[0],
      salesStatus: '该渠道不售',
      url: 'https://shopee.com.my/read-only-retained-link',
    };
    vi.mocked(roleMod.canEditConfig).mockReturnValue(false);
    vi.mocked(opsApi.fetchPreLinks).mockResolvedValue({ ...SAMPLE_PRE_VIEW, rows: [naRow] });
    renderWorkbench();
    const cell = await screen.findByTestId('pre-url-cell-L0000001');
    expect(cell.textContent).toContain('该渠道无售');
    expect(cell.getAttribute('title') || '').not.toContain(naRow.url);
  });

  it('采前冲突后失焦不能自动覆盖新链接，手动重试可比较并保留草稿', async () => {
    const url = 'https://example.com/other-editor';
    const mine = 'https://example.com/mine';
    vi.mocked(opsApi.fetchPreLinks).mockResolvedValueOnce({ ...SAMPLE_PRE_VIEW, tablesVersion: 'before' })
      .mockResolvedValueOnce({ ...SAMPLE_PRE_VIEW, tablesVersion: 'after',
        rows: SAMPLE_PRE_VIEW.rows.map((row) => row.rowId === 'L0000001' ? { ...row, url } : row) });
    vi.mocked(opsApi.savePreLinks).mockRejectedValueOnce(new AdminApiError(409, '版本冲突'));
    renderWorkbench();
    fireEvent.click(await screen.findByTestId('pre-edit-url-L0000001'));
    const editor = () => screen.getByTestId('pre-url-input-L0000001') as HTMLInputElement;
    fireEvent.change(editor(), { target: { value: mine } });
    fireEvent.keyDown(editor(), { key: 'Enter' });
    await waitFor(() => expect(opsApi.fetchPreLinks).toHaveBeenCalledTimes(2));
    expect(opsApi.savePreLinks).toHaveBeenCalledWith(expect.objectContaining({ expectedVersion: 'before' }));
    await waitFor(() => expect(editor().disabled).toBe(false));
    fireEvent.blur(editor());
    expect(opsApi.savePreLinks).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(editor(), { key: 'Enter' });
    expect((await screen.findByRole('dialog')).textContent).toContain(url);
    fireEvent.click(screen.getByText('保留草稿'));
    await waitFor(() => expect(editor().disabled).toBe(false));
    expect(editor().value).toBe(mine);
    expect(opsApi.savePreLinks).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['409 版本冲突', new AdminApiError(409, '数据已被其他用户更新，请刷新后重试')],
    ['网络错误', new AdminApiError(0, '无法连接服务器')],
  ])('链接保存发生%s时保留草稿，Enter+blur 不重复提交，Esc 仍可取消', async (_label, failure) => {
    vi.mocked(opsApi.savePreLinks).mockRejectedValue(failure);
    renderWorkbench();
    const cell = await screen.findByTestId('pre-url-cell-L0000001');
    fireEvent.click(within(cell).getByTestId('pre-edit-url-L0000001'));
    const editor = screen.getByTestId('pre-url-input-L0000001') as HTMLInputElement;
    const draft = 'https://shopee.com.my/draft-must-survive';
    fireEvent.change(editor, { target: { value: draft } });
    fireEvent.keyDown(editor, { key: 'Enter' });
    fireEvent.blur(editor);
    await waitFor(() => expect(opsApi.savePreLinks).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      const retained = screen.getByTestId('pre-url-input-L0000001') as HTMLInputElement;
      expect(retained.value).toBe(draft);
    });
    fireEvent.keyDown(screen.getByTestId('pre-url-input-L0000001'), { key: 'Escape' });
    expect(screen.queryByTestId('pre-url-input-L0000001')).toBeNull();
    expect(opsApi.savePreLinks).toHaveBeenCalledTimes(1);
  });

  it('链接保存成功也等待刷新完成才关闭编辑器，中文输入法 Enter 不提交', async () => {
    let resolveRefresh!: (value: opsApi.OpsPreLinksView) => void;
    const refreshPending = new Promise<opsApi.OpsPreLinksView>((resolve) => {
      resolveRefresh = resolve;
    });
    renderWorkbench();
    await screen.findByTestId('pre-url-cell-L0000001');
    const initialFetchCount = vi.mocked(opsApi.fetchPreLinks).mock.calls.length;
    vi.mocked(opsApi.fetchPreLinks).mockReturnValueOnce(refreshPending);

    fireEvent.click(screen.getByTestId('pre-edit-url-L0000001'));
    const editor = screen.getByTestId('pre-url-input-L0000001') as HTMLInputElement;
    fireEvent.change(editor, { target: { value: 'https://shopee.com.my/wait-for-refresh' } });
    fireEvent.keyDown(editor, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(editor, { key: 'Enter', keyCode: 229, isComposing: false });
    expect(opsApi.savePreLinks).not.toHaveBeenCalled();

    fireEvent.keyDown(editor, { key: 'Enter', keyCode: 13, isComposing: false });
    fireEvent.blur(editor);
    await waitFor(() => expect(opsApi.savePreLinks).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(opsApi.fetchPreLinks).toHaveBeenCalledTimes(initialFetchCount + 1));
    expect((screen.getByTestId('pre-url-input-L0000001') as HTMLInputElement).value).toBe('https://shopee.com.my/wait-for-refresh');

    resolveRefresh(SAMPLE_PRE_VIEW);
    await waitFor(() => expect(screen.queryByTestId('pre-url-input-L0000001')).toBeNull());
    expect(opsApi.savePreLinks).toHaveBeenCalledTimes(1);
  });

  it('无售侧栏编辑不展示旧链且不擅自恢复在售', async () => {
    const retainedUrl = 'https://shopee.com.my/sidepane-retained-na';
    const naRow = { ...SAMPLE_PRE_VIEW.rows[0], url: retainedUrl, shop: '3P', salesStatus: '该渠道不售' };
    const onSavePre = vi.fn().mockResolvedValue(true);
    render(
      <AntdApp>
        <WebSidePane
          target={{ source: 'pre', row: naRow }}
          platforms={['Shopee', 'Lazada']}
          busy={false}
          onClose={() => undefined}
          onSavePre={onSavePre}
          onResolvePost={vi.fn()}
        />
      </AntdApp>,
    );
    const input = await screen.findByTestId('ops-backfill-url-input') as HTMLInputElement;
    expect(input.value).toBe('');
    expect(screen.queryByText(retainedUrl)).toBeNull();
    expect(screen.getByTestId('ops-open-new-tab-btn').getAttribute('href')).not.toContain(retainedUrl);
    expect(screen.getByTestId('ops-pre-save-link').textContent).toBe('保存链接');

    fireEvent.change(input, { target: { value: 'https://shopee.com.my/sidepane-new-while-na' } });
    fireEvent.click(screen.getByTestId('ops-pre-save-link'));
    await waitFor(() => expect(onSavePre).toHaveBeenCalledWith(naRow, expect.objectContaining({
      url: 'https://shopee.com.my/sidepane-new-while-na',
      shop: '3P',
      salesStatus: '该渠道不售',
    })));
  });

  it('采后详情分清采集时和现行链接，折叠同一任务内的其他地址并过滤无效证据', () => {
    const item = { ...SAMPLE_POST_VIEW.items[0], url: 'https://shop.test/main', preLinkUrl: 'https://shop.test/current',
      sourceEvidence: { version: 1 as const, sources: ['main', 'second', 'second', ''].map((part, i) => ({
        url: part ? `https://shop.test/${part}` : 'javascript:invalid',
        summary: '另一个颜色', screenshot: '', sheet: '未入全量_具体原因', line: i + 1, row_key: `src${i}`, batch_id: 'week',
      })) } };
    const pane = (post: opsApi.OpsPostReviewItem) => (
      <AntdApp>
        <WebSidePane target={{ source: 'post', item: post }} platforms={['Lazada']} busy={false} onClose={vi.fn()}
          onSavePre={vi.fn()} onResolvePost={vi.fn()} />
      </AntdApp>
    );
    const { rerender } = render(pane(item));
    expect(screen.getByText('采集时链接')).toBeTruthy();
    expect(screen.getByText('当前链接')).toBeTruthy();
    const extra = screen.getByText('其他采集链接（1）');
    expect(extra.closest('details')?.open).toBe(false);
    fireEvent.click(extra);
    expect(screen.getAllByText('https://shop.test/second')).toHaveLength(1);
    expect(screen.getByText('另一个颜色')).toBeTruthy();
    expect(screen.queryByText('javascript:invalid')).toBeNull();
    rerender(pane({ ...item, sourceEvidence: undefined, preLinkUrl: item.url }));
    expect(screen.queryByText(/其他采集链接/)).toBeNull();
    expect(screen.queryByText('当前链接')).toBeNull();
    expect(document.querySelectorAll('.lpl-web-kv a[href="https://shop.test/main"]')).toHaveLength(1);
  });

  it('新增产品抽屉：数据未就绪占位、展开型号显示全部规格且报错文案零行ID不重复', async () => {
    const errText = apiErrorText(
      new AdminApiError(400, '「X7e · 8+256GB · Amazon」已存在，请直接编辑原行或先删除重复行', []),
    );
    expect(errText).toBe('「X7e · 8+256GB · Amazon」已存在，请直接编辑原行或先删除重复行');
    expect(errText).not.toContain('L000');

    const onAdd = vi.fn().mockResolvedValue(undefined);
    const eightConfigs = [
      '4+64GB', '4+128GB', '6+128GB', '8+128GB', '8+256GB', '12+256GB', '12+512GB', '16+1TB',
    ].map((c1) => ({ c1, c2: 'WiFi', c3: '', c4: '', c5: '' }));
    const treeWith8: opsApi.OpsPublicTreeModel[] = [
      {
        brand: 'APPLE',
        series: 'iPad Pro',
        model: "iPad Pro M5 11'",
        displayName: "iPad Pro M5 11'",
        configs: eightConfigs,
        defaultConfig: eightConfigs[0],
        existingCount: 0,
      },
    ];
    const { rerender } = render(
      <AntdApp>
        <ProductTreeDrawer
          open
          dataReady={false}
          cc="SA"
          countryName="沙特"
          industry="平板"
          publicTree={[]}
          busy={false}
          onClose={() => undefined}
          onAddFromTree={onAdd}
          onCreateProduct={vi.fn().mockResolvedValue(undefined)}
        />
      </AntdApp>,
    );
    expect(document.body.textContent).toContain('正在加载 沙特 / 平板');

    rerender(
      <AntdApp>
        <ProductTreeDrawer
          open
          dataReady
          cc="SA"
          countryName="沙特"
          industry="平板"
          publicTree={treeWith8}
          busy={false}
          onClose={() => undefined}
          onAddFromTree={onAdd}
          onCreateProduct={vi.fn().mockResolvedValue(undefined)}
        />
      </AntdApp>,
    );
    const drawerTable = await screen.findByTestId('ops-product-tree');
    const model = within(drawerTable).getByRole('button', { name: /iPad Pro M5/ });
    fireEvent.click(model);
    expect(within(drawerTable).queryByText('16+1TB / WiFi')).toBeNull();
    fireEvent.click(model);
    expect(within(drawerTable).getAllByRole('button', { name: /加入/ })).toHaveLength(8);
    fireEvent.click(within(drawerTable).getByRole('button', { name: '16+1TB / WiFi 加入' }));
    await waitFor(() => {
      expect(onAdd).toHaveBeenCalledWith(
        expect.objectContaining({
          model: "iPad Pro M5 11'",
          slots: eightConfigs[7],
          addToTreeIfNewGranularity: false,
        }),
      );
    });
  });

  it('独立运营工作台页头不与价格走势并排，且支持弹出外部采集合作方对接方案', async () => {
    renderWorkbench();
    await screen.findByTestId('ops-pre-table');

    expect(screen.queryByTestId('header-nav-dashboard')).toBeNull();
    expect(screen.getByTestId('header-nav-ops-pre')).toBeTruthy();
    expect(screen.getByTestId('header-nav-ops-post')).toBeTruthy();

    expect(screen.queryByTestId('header-ops-partner-spec')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    fireEvent.click(await screen.findByText('采集对接方案'));
    const modal = await screen.findByTestId('ops-partner-spec-modal');
    expect(modal.textContent).toContain('网络制式');
    expect(modal.textContent).toContain('柔光屏');
    expect(modal.textContent).toContain('材质');
    expect(modal.textContent).toContain('预留');
    expect(modal.textContent).not.toMatch(/配置[1-5]/);
    expect(screen.getByTestId('partner-spec-copy-md')).toBeTruthy();
    expect(screen.getByTestId('partner-spec-download-md')).toBeTruthy();
  });

  it('侧栏网页预览支持离线扩展安装引导、已装扩展自动直连内嵌与新链接一键捕获回填', async () => {
    delete document.documentElement.dataset.pricelensEmbedHelper;
    try {
      window.localStorage?.removeItem?.('pricelens.ops.syncCompanion');
    } catch {
      // jsdom without localStorage
    }

    const shopeeRow = {
      ...SAMPLE_PRE_VIEW.rows[0],
      platform: 'Shopee',
      url: 'https://shopee.com.my/HUAWEI-Pura-90s-Pro-i.123.456',
    };

    const { rerender } = render(
      <AntdApp>
        <WebSidePane
          target={{ source: 'pre', row: shopeeRow }}
          platforms={['Shopee', 'Lazada']}
          busy={false}
          onClose={() => undefined}
          onSavePre={vi.fn()}
          onResolvePost={vi.fn()}
        />
      </AntdApp>,
    );

    fireEvent.click(screen.getByRole('button', { name: '网页预览' }));
    expect(screen.queryByTitle(/Pura 90s Pro Shopee/)).toBeNull();
    fireEvent.click(screen.getByTestId('ops-embed-helper-open-btn'));
    const guideModal = await screen.findByTestId('ops-embed-helper-modal');
    expect(guideModal.textContent).toContain('chrome://extensions');
    expect(screen.getByTestId('ops-embed-helper-download')).toBeTruthy();

    document.documentElement.dataset.pricelensEmbedHelper = '1.0.0';
    fireEvent(window, new CustomEvent('pricelens-embed-helper-ready', { detail: { version: '1.0.0' } }));

    await waitFor(() => {
      expect(screen.getByTestId('ops-embed-helper-active').textContent).toContain('v1.0.0');
      const iframe = screen.getByTitle(/Pura 90s Pro Shopee/) as HTMLIFrameElement;
      expect(iframe.src).toBe('https://shopee.com.my/HUAWEI-Pura-90s-Pro-i.123.456');
      expect(iframe.getAttribute('sandbox') || '').not.toContain('allow-top-navigation');
    });

    const newProductUrl = 'https://shopee.com.my/HUAWEI-Mate-70-Pro-Official-i.123.999';
    fireEvent(
      window,
      new CustomEvent('pricelens-embed-nav', {
        detail: { source: 'iframe', url: newProductUrl, title: 'HUAWEI Mate 70 Pro Official | Shopee Malaysia' },
      }),
    );

    const captureBar = await screen.findByTestId('ops-captured-url-bar');
    expect(captureBar.textContent).toContain('HUAWEI Mate 70 Pro Official');
    fireEvent.click(screen.getByTestId('ops-captured-url-apply'));

    const urlInput = screen.getByTestId('ops-backfill-url-input') as HTMLInputElement;
    expect(urlInput.value).toBe(newProductUrl);

    delete document.documentElement.dataset.pricelensEmbedHelper;
    rerender(<AntdApp><div /></AntdApp>);
  });

  it('有效与空白格都有常驻铅笔，网址只打开新窗口，铅笔编辑后 Esc 零请求', async () => {
    renderWorkbench();
    const shopeeCell = await screen.findByTestId('pre-url-cell-L0000001');
    const emptyCell = document.querySelector('[data-testid^="pre-url-cell-"][data-platform="官网"][aria-label="Pura 90s Pro 12+512GB 官网 链接"]') as HTMLElement;
    expect(emptyCell).toBeTruthy();
    expect(within(shopeeCell).getByRole('button', { name: '编辑 Pura 90s Pro 12+512GB Shopee 商品链接' })).toBeTruthy();
    expect(within(emptyCell).getByRole('button', { name: '编辑 Pura 90s Pro 12+512GB 官网 商品链接' })).toBeTruthy();

    const link = within(shopeeCell).getByRole('link');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(link.textContent).toContain('shopee.com.my');
    fireEvent.click(link);
    fireEvent.click(shopeeCell);
    expect(screen.queryByTestId('pre-url-input-L0000001')).toBeNull();
    expect(opsApi.savePreLinks).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('pre-edit-url-L0000001'));
    const editor = screen.getByTestId('pre-url-input-L0000001');
    fireEvent.change(editor, { target: { value: 'https://shopee.com.my/cancel-me' } });
    fireEvent.keyDown(editor, { key: 'Escape' });
    fireEvent.blur(editor);
    expect(opsApi.savePreLinks).not.toHaveBeenCalled();
  });

  it('空白格 Enter 进入编辑，直接粘贴保留文本且不自动写库，确认时才保存', async () => {
    renderWorkbench();
    await screen.findByTestId('ops-pre-table');
    const emptyCell = document.querySelector('[data-testid^="pre-url-cell-"][data-platform="官网"][aria-label="Pura 90s Pro 12+512GB 官网 链接"]') as HTMLElement;
    fireEvent.keyDown(emptyCell, { key: 'Enter' });
    let editor = within(emptyCell).getByRole('textbox', { name: 'Pura 90s Pro 12+512GB 官网 商品链接' });
    fireEvent.keyDown(editor, { key: 'Escape' });
    expect(opsApi.savePreLinks).not.toHaveBeenCalled();

    const pasted = 'https://example.com/pasted-only-on-enter';
    fireEvent.paste(emptyCell, { clipboardData: { getData: () => pasted } });
    editor = within(emptyCell).getByRole('textbox', { name: 'Pura 90s Pro 12+512GB 官网 商品链接' }) as HTMLInputElement;
    expect((editor as HTMLInputElement).value).toBe(pasted);
    expect(opsApi.savePreLinks).not.toHaveBeenCalled();
    fireEvent.keyDown(editor, { key: 'Enter', keyCode: 13 });
    await waitFor(() => expect(opsApi.savePreLinks).toHaveBeenCalledTimes(1));
    expect(opsApi.savePreLinks).toHaveBeenCalledWith(expect.objectContaining({
      upserts: [expect.objectContaining({ platform: '官网', url: pasted, salesStatus: '在售' })],
    }));
  });

  it('只读角色不渲染铅笔，空白格粘贴和 Enter 都不会进入编辑', async () => {
    vi.mocked(roleMod.canEditConfig).mockReturnValue(false);
    renderWorkbench();
    await screen.findByTestId('ops-pre-table');
    expect(screen.queryByRole('button', { name: /^编辑 .* 商品链接$/ })).toBeNull();
    const emptyCell = document.querySelector('[data-testid^="pre-url-cell-"][data-platform="官网"][aria-label="Pura 90s Pro 12+512GB 官网 链接"]') as HTMLElement;
    fireEvent.paste(emptyCell, { clipboardData: { getData: () => 'https://example.com/read-only' } });
    fireEvent.keyDown(emptyCell, { key: 'Enter' });
    expect(screen.queryByRole('textbox', { name: /官网 商品链接/ })).toBeNull();
    expect(opsApi.savePreLinks).not.toHaveBeenCalled();
  });

  it('上周结果只显示目标周的真实问题，可直跳对应记录，缺回传留空', async () => {
    const firstHint = SAMPLE_PRE_VIEW.rows[1].postHint!;
    const secondHint: opsApi.OpsPostHint = {
      postId: 'Q0000002', week: '2026W50', issueType: '缺货', summary: '上周真实缺货', url: SAMPLE_PRE_VIEW.rows[1].url,
    };
    const secondPost: opsApi.OpsPostReviewItem = {
      ...SAMPLE_POST_VIEW.items[0], rowId: 'Q0000002', week: '2026W50', issueType: '缺货', summary: '上周真实缺货',
    };
    vi.mocked(opsApi.fetchPreLinks).mockResolvedValue({
      ...SAMPLE_PRE_VIEW,
      postOpenCount: 2,
      collectionWeek: '2026W50',
      rows: SAMPLE_PRE_VIEW.rows.map((row) => row.rowId === 'L0000002'
        ? { ...row, postHints: [firstHint, secondHint], postHintCount: 2 }
        : row),
    });
    vi.mocked(opsApi.fetchPostReview).mockResolvedValue({
      ...SAMPLE_POST_VIEW,
      week: '2026W50',
      weeks: ['2026W50', '2026W51'],
      counts: { all: 2, 需换链: 1, 缺货: 1, 异常价: 0 },
      openTotal: 2,
      badgeCount: 2,
      items: [secondPost, SAMPLE_POST_VIEW.items[0]],
    });
    renderWorkbench();
    const collection = await screen.findByTestId('pre-collection-cell-L0000001');
    expect(screen.getByTestId('pre-url-cell-L0000002').textContent).not.toContain('缺货');
    expect(screen.getByTestId('pre-collection-cell-L0000003').textContent).toBe('');
    expect(collection.textContent).toContain('Lazada');
    expect(collection.textContent).not.toContain('链接不符');
    expect(screen.getByTestId('header-nav-ops-post').textContent).not.toContain('2');
    fireEvent.click(within(collection).getByRole('button', { name: 'Lazada 2026W50 缺货，查看采后记录' }));
    const target = await screen.findByTestId('post-leaf-Q0000002');
    await waitFor(() => expect(target.className).toContain('row-active'));
    expect(opsApi.fetchPostReview).toHaveBeenCalledWith(expect.objectContaining({ week: '2026W50', status: '待确认' }));
  });

  it('最右操作列按平台切换状态，其他平台与规格保持不变', async () => {
    let currentRows = SAMPLE_PRE_VIEW.rows.map((row) => ({ ...row, shop: row.platform === 'Lazada' ? '3P' : '1P' }));
    vi.mocked(opsApi.fetchPreLinks).mockImplementation(async () => ({ ...SAMPLE_PRE_VIEW, rows: currentRows }));
    vi.mocked(opsApi.savePreLinks).mockImplementation(async (payload) => {
      const patch = payload.upserts?.[0];
      if (patch) {
        currentRows = currentRows.map((row) => row.rowId === patch.rowId ? { ...row, ...patch } : row);
      }
      return { ok: true, savedLinks: 1, deletedLinks: 0, addedToTree: true, proposalCreated: false };
    });
    renderWorkbench();
    await screen.findByTestId('pre-url-cell-L0000002');
    await choosePlatformStatus('Pura 90s Pro 12+512GB', 'Lazada 标记无售');
    await waitFor(() => expect(opsApi.savePreLinks).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(opsApi.savePreLinks).mock.calls[0][0];
    expect(payload.upserts).toHaveLength(1);
    expect(payload.upserts?.[0]).toMatchObject({
      rowId: 'L0000002', platform: 'Lazada', salesStatus: '该渠道不售', url: SAMPLE_PRE_VIEW.rows[1].url, shop: '3P',
    });
    expect(payload.upserts?.[0].linkIntent).toBeUndefined();
    await waitFor(() => expect(screen.getByTestId('pre-url-cell-L0000002').textContent).toContain('该渠道无售'));
    expect(screen.getByTestId('pre-url-cell-L0000001').querySelector('a[href]')).toBeTruthy();
    expect(screen.getByTestId('pre-url-cell-L0000003').querySelector('a[href]')).toBeTruthy();
    expect(screen.getByTestId('pre-url-cell-L0000001').textContent).not.toContain('该渠道无售');
    expect(screen.getByTestId('pre-url-cell-L0000003').textContent).not.toContain('该渠道无售');
  });

  it('采集时旧址只用于查看，不能自动充当待回填的新链接', async () => {
    window.history.replaceState(null, '', '/?p=ops&tab=post&cc=MY');
    renderWorkbench();
    fireEvent.click(await screen.findByTestId('post-open-side-Q0000001'));
    const input = await screen.findByTestId('ops-backfill-url-input') as HTMLInputElement;
    expect(input.value).toBe('');
    expect((screen.getByTestId('ops-post-backfill') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('ops-post-backfill'));
    expect(opsApi.resolvePostReview).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'https://example.com/replacement' } });
    expect((screen.getByTestId('ops-post-backfill') as HTMLButtonElement).disabled).toBe(false);
  });

  it.each([
    ['缺货', '确认缺货', 'ops-post-confirm-oos'],
    ['需换链', '维持原链', 'ops-post-keep-url'],
    ['异常价', '申请补采', 'ops-post-recrawl'],
  ])('未定位目标的%s任务仅禁用回写动作，表格和侧栏保持一致', async (issueType, action, actionId) => {
    window.history.replaceState(null, '', '/?p=ops&tab=post&cc=MY');
    const item: opsApi.OpsPostReviewItem = { ...SAMPLE_POST_VIEW.items[0], issueType,
      matchStatus: 'conflict', matchReason: 'spec_conflict', preLinkId: '', preLinkUrl: '' };
    vi.mocked(opsApi.fetchPostReview).mockResolvedValue({ ...SAMPLE_POST_VIEW, items: [item] });
    renderWorkbench();
    const row = within(await screen.findByTestId('post-leaf-Q0000001'));
    expect(row.queryByTestId('post-url-input-Q0000001')).toBeNull();
    expect((row.getByRole('button', { name: action }) as HTMLButtonElement).disabled).toBe(false);
    const na = row.queryByRole('button', { name: '标记无售' }) as HTMLButtonElement | null;
    if (issueType !== '异常价') expect(na?.disabled).toBe(true);
    fireEvent.click(row.getByTestId('post-open-side-Q0000001'));
    const detail = within(await screen.findByTestId('ops-web-side-pane'));
    expect(await detail.findByText('采集规格与清单无法一一对应')).toBeTruthy();
    expect(detail.queryByTestId('ops-backfill-url-input')).toBeNull();
    expect(detail.queryByTestId('ops-post-backfill')).toBeNull();
    expect((detail.getByTestId(actionId) as HTMLButtonElement).disabled).toBe(false);
    expect(opsApi.resolvePostReview).not.toHaveBeenCalled();
  });

  it('输入框和详情按任务共用草稿，切换页签不清空，退出工作台时可取消', async () => {
    window.history.replaceState(null, '', '/?p=ops&tab=post&cc=MY&ind=phone');
    renderWorkbench();
    const prompt = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const input = await screen.findByTestId('post-url-input-Q0000001') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'https://example.com/inline' } });
    fireEvent.click(screen.getByTestId('post-open-side-Q0000001'));
    const detail = await screen.findByTestId('ops-backfill-url-input') as HTMLInputElement;
    expect(detail.value).toBe('https://example.com/inline');
    fireEvent.change(detail, { target: { value: 'https://example.com/detail' } });
    expect(input.value).toBe('https://example.com/detail');
    fireEvent.click(screen.getByTestId('header-nav-ops-pre'));
    await screen.findByTestId('ops-pre-table');
    fireEvent.click(screen.getByTestId('header-nav-ops-post'));
    const restored = await screen.findByTestId('post-url-input-Q0000001') as HTMLInputElement;
    expect(restored.value).toBe('https://example.com/detail');
    fireEvent.click(screen.getByTestId('header-ops-to-config'));
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(window.location.search).toContain('p=ops');
    fireEvent.focus(restored);
    fireEvent.keyDown(restored, { key: 'Escape' });
    expect(restored.value).toBe('');
    expect(opsApi.resolvePostReview).not.toHaveBeenCalled();
  });

  it.each(['请求失败', '刷新失败'])('采后回填%s时保留草稿且 Enter+blur 不重复提交', async (failureKind) => {
    window.history.replaceState(null, '', '/?p=ops&tab=post&cc=MY');
    renderWorkbench();
    const input = await screen.findByRole('textbox', { name: 'Pura 90s Pro 12+512GB Lazada 新链接' }) as HTMLInputElement;
    const draft = 'https://example.com/post-draft-must-survive';
    fireEvent.change(input, { target: { value: draft } });
    if (failureKind === '请求失败') {
      vi.mocked(opsApi.resolvePostReview).mockRejectedValue(new AdminApiError(0, '无法连接服务器'));
    } else {
      vi.mocked(opsApi.fetchPostReview).mockRejectedValueOnce(new AdminApiError(0, '刷新失败'));
    }
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 });
    fireEvent.blur(input);
    await waitFor(() => expect(opsApi.resolvePostReview).toHaveBeenCalledTimes(1));
    await waitFor(() => expect((screen.getByTestId('post-url-input-Q0000001') as HTMLInputElement).value).toBe(draft));
    expect(opsApi.resolvePostReview).toHaveBeenCalledTimes(1);
    expect((screen.getByTestId('post-backfill-btn-Q0000001') as HTMLButtonElement).disabled).toBe(false);
  });

  it.each([
    ['确认缺货', 'confirm_oos'],
    ['标记无售', 'mark_na'],
  ] as const)('采后%s仍使用既有解析动作', async (label, action) => {
    window.history.replaceState(null, '', '/?p=ops&tab=post&cc=MY');
    vi.mocked(opsApi.fetchPostReview).mockResolvedValue({
      ...SAMPLE_POST_VIEW,
      counts: { all: 1, 需换链: 0, 缺货: 1, 异常价: 0 },
      items: [{ ...SAMPLE_POST_VIEW.items[0], issueType: '缺货' }],
    });
    renderWorkbench();
    const row = await screen.findByTestId('post-leaf-Q0000001');
    fireEvent.click(within(row).getByRole('button', { name: label }));
    await waitFor(() => expect(opsApi.resolvePostReview).toHaveBeenCalledWith(expect.objectContaining({
      rowId: 'Q0000001', action,
    })));
    expect(opsApi.savePreLinks).not.toHaveBeenCalled();
  });

  it('采后分段按钮与详情视图都暴露 aria-pressed', async () => {
    window.history.replaceState(null, '', '/?p=ops&tab=post&cc=MY');
    renderWorkbench();
    const row = await screen.findByTestId('post-leaf-Q0000001');
    const allType = screen.getByRole('button', { name: '全部 1' });
    const oosType = screen.getByRole('button', { name: '缺货 0' });
    expect(allType.getAttribute('aria-pressed')).toBe('true');
    expect(oosType.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(oosType);
    expect(oosType.getAttribute('aria-pressed')).toBe('true');
    expect(allType.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('ops-post-status-todo').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('ops-post-status-done').getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(allType);
    fireEvent.click(screen.getByTestId('post-open-side-Q0000001'));
    const detail = screen.getByRole('button', { name: '采集详情' });
    const web = screen.getByRole('button', { name: '网页预览' });
    expect(detail.getAttribute('aria-pressed')).toBe('true');
    expect(web.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(web);
    expect(web.getAttribute('aria-pressed')).toBe('true');
    expect(detail.getAttribute('aria-pressed')).toBe('false');
  });

  it('详情分隔条报告实际宽度，支持左右步进、Home/End 与 pointer cancel 恢复', async () => {
    window.history.replaceState(null, '', '/?p=ops&tab=post&cc=MY');
    renderWorkbench();
    const row = await screen.findByTestId('post-leaf-Q0000001');
    fireEvent.click(within(row).getByTestId('post-open-side-Q0000001'));
    const slider = screen.getByRole('slider', { name: '采集详情栏宽度' });
    const initial = Number(slider.getAttribute('aria-valuenow'));
    expect(initial).toBeGreaterThan(0);
    expect(slider.getAttribute('aria-valuetext')).toMatch(/像素.*%/);
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(Number(slider.getAttribute('aria-valuenow'))).toBe(initial + 16);
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    expect(Number(slider.getAttribute('aria-valuenow'))).toBe(initial);
    fireEvent.keyDown(slider, { key: 'Home' });
    const min = Number(slider.getAttribute('aria-valuemin'));
    expect(Number(slider.getAttribute('aria-valuenow'))).toBe(min);
    fireEvent.keyDown(slider, { key: 'End' });
    const max = Number(slider.getAttribute('aria-valuemax'));
    expect(Number(slider.getAttribute('aria-valuenow'))).toBe(max);

    fireEvent.pointerDown(slider, { pointerId: 7, button: 0, clientX: 500 });
    fireEvent.pointerMove(slider, { pointerId: 7, clientX: 600, buttons: 1 });
    expect(Number(slider.getAttribute('aria-valuenow'))).not.toBe(max);
    fireEvent.pointerCancel(slider, { pointerId: 7 });
    expect(Number(slider.getAttribute('aria-valuenow'))).toBe(max);
  });

  it('采前侧栏 409 保留行在刷新变化或消失后仍保留原草稿目标', () => {
    const current = { source: 'pre', row: SAMPLE_PRE_VIEW.rows[0] } as const;
    const changedRows = [{ ...SAMPLE_PRE_VIEW.rows[0], url: 'https://example.com/conflict-version', shop: '冲突店铺' }];
    const refresh = (OpsWorkbenchPageModule as unknown as {
      refreshPreSidePaneTarget?: (
        target: typeof current,
        rows: opsApi.OpsPreLinkRow[],
        preserveRowId?: string,
      ) => typeof current | null;
    }).refreshPreSidePaneTarget;
    expect(refresh).toBeTypeOf('function');
    expect(refresh!(current, changedRows, 'L0000001')).toBe(current);
    expect(refresh!(current, [], 'L0000001')).toBe(current);
    expect(refresh!(current, changedRows)).toEqual({ source: 'pre', row: changedRows[0] });
    expect(refresh!(current, [])).toBeNull();
  });

  it('采后侧栏 409 后刷新到冲突记录仍保留草稿与侧栏，成功重试后才关闭', async () => {
    const draft = 'https://example.com/side-draft-after-409-conflict';
    const input = await renderPostSideWithDraft(draft);
    vi.mocked(opsApi.resolvePostReview).mockRejectedValueOnce(new AdminApiError(409, '版本冲突'));
    vi.mocked(opsApi.fetchPostReview).mockResolvedValueOnce({
      ...SAMPLE_POST_VIEW,
      items: [{
        ...SAMPLE_POST_VIEW.items[0],
        url: 'https://example.com/conflict-crawl-url',
        newUrl: 'https://example.com/conflict-new-url',
        preLinkShop: '冲突店铺',
        note: '冲突备注',
        summary: '冲突版本已刷新',
      }],
    });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 });
    await within(screen.getByTestId('ops-post-table')).findByText('冲突版本已刷新');
    expect(opsApi.resolvePostReview).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('ops-web-side-pane')).toBeTruthy();
    expect((screen.getByTestId('ops-backfill-url-input') as HTMLInputElement).value).toBe(draft);

    vi.mocked(opsApi.fetchPostReview).mockResolvedValueOnce({ ...SAMPLE_POST_VIEW, items: [] });
    fireEvent.keyDown(screen.getByTestId('ops-backfill-url-input'), { key: 'Enter', keyCode: 13 });
    await waitFor(() => expect(screen.queryByTestId('ops-web-side-pane')).toBeNull());
    expect(opsApi.resolvePostReview).toHaveBeenCalledTimes(2);
  });

  it('采后冲突刷新后再次回填须确认当前链接，替换时使用最新版本号', async () => {
    const mine = 'https://example.com/post-draft';
    const other = 'https://example.com/post-other';
    const input = await renderPostSideWithDraft(mine);
    vi.mocked(opsApi.resolvePostReview).mockRejectedValueOnce(new AdminApiError(409, '版本冲突'));
    vi.mocked(opsApi.fetchPostReview).mockResolvedValueOnce({ ...SAMPLE_POST_VIEW, tablesVersion: 'after',
      items: [{ ...SAMPLE_POST_VIEW.items[0], preLinkUrl: other, summary: '新链接加载完成' }] });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 });
    await within(screen.getByTestId('ops-post-table')).findByText('新链接加载完成');
    fireEvent.keyDown(screen.getByTestId('ops-backfill-url-input'), { key: 'Enter', keyCode: 13 });
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain(other);
    expect(dialog.textContent).toContain(mine);
    expect(opsApi.resolvePostReview).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByText('替换当前链接'));
    await waitFor(() => expect(opsApi.resolvePostReview).toHaveBeenLastCalledWith(expect.objectContaining({
      action: 'backfill_url', newUrl: mine, expectedVersion: 'after',
    })));
  });

  it('采后侧栏 409 后刷新记录消失仍保留草稿与侧栏，成功重试后才关闭', async () => {
    const draft = 'https://example.com/side-draft-after-409-missing';
    const input = await renderPostSideWithDraft(draft);
    vi.mocked(opsApi.resolvePostReview).mockRejectedValueOnce(new AdminApiError(409, '版本冲突'));
    vi.mocked(opsApi.fetchPostReview).mockResolvedValueOnce({ ...SAMPLE_POST_VIEW, items: [] });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 });
    await within(screen.getByTestId('ops-post-table')).findByText('当前无记录');
    expect(opsApi.resolvePostReview).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('ops-web-side-pane')).toBeTruthy();
    expect((screen.getByTestId('ops-backfill-url-input') as HTMLInputElement).value).toBe(draft);

    vi.mocked(opsApi.fetchPostReview).mockResolvedValueOnce({ ...SAMPLE_POST_VIEW, items: [] });
    fireEvent.keyDown(screen.getByTestId('ops-backfill-url-input'), { key: 'Enter', keyCode: 13 });
    await waitFor(() => expect(screen.queryByTestId('ops-web-side-pane')).toBeNull());
    expect(opsApi.resolvePostReview).toHaveBeenCalledTimes(2);
  });

  it('侧栏 Esc 取消当前按键编辑后，下一次 Enter 仍保存当前草稿且仅一次', async () => {
    const draft = 'https://example.com/side-draft-after-escape';
    const input = await renderPostSideWithDraft(draft);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.getByTestId('ops-web-side-pane')).toBeTruthy();
    expect(input.value).toBe(draft);
    expect(opsApi.resolvePostReview).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 });
    fireEvent.blur(input);
    await waitFor(() => expect(opsApi.resolvePostReview).toHaveBeenCalledTimes(1));
    expect(opsApi.resolvePostReview).toHaveBeenCalledWith(expect.objectContaining({
      rowId: 'Q0000001', action: 'backfill_url', newUrl: draft,
    }));
  });

  it('slider 使用侧栏实际布局宽度，初始百分比与 Home/End 均和 CSS 宽度一致', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('lpl-ops-workspace')) return rectOf(1000);
      if (this.classList.contains('lpl-ops-right')) {
        const requested = this.style.width ? Number.parseFloat(this.style.width) : 460;
        return rectOf(Math.max(390, Math.min(680, requested)));
      }
      return rectOf(0);
    });
    window.history.replaceState(null, '', '/?p=ops&tab=post&cc=MY');
    renderWorkbench();
    const row = await screen.findByTestId('post-leaf-Q0000001');
    fireEvent.click(within(row).getByTestId('post-open-side-Q0000001'));
    const pane = screen.getByTestId('ops-web-side-pane') as HTMLElement;
    const slider = screen.getByRole('slider', { name: '采集详情栏宽度' });
    await waitFor(() => expect(slider.getAttribute('aria-valuenow')).toBe('460'));
    expect(slider.getAttribute('aria-valuetext')).toContain('460 像素');
    expect(slider.getAttribute('aria-valuetext')).toContain('46%');
    expect(pane.style.width).toBe('');

    fireEvent.keyDown(slider, { key: 'Home' });
    await waitFor(() => expect(slider.getAttribute('aria-valuenow')).toBe('390'));
    expect(pane.style.width).toBe('390px');
    expect(Number(pane.getBoundingClientRect().width)).toBe(390);

    fireEvent.keyDown(slider, { key: 'End' });
    await waitFor(() => expect(slider.getAttribute('aria-valuenow')).toBe('555'));
    expect(slider.getAttribute('aria-valuemax')).toBe('555');
    expect(pane.style.width).toBe('555px');
    expect(Number(pane.getBoundingClientRect().width)).toBe(555);
  });

  it('有效链接格与无售格按 Enter 不进入编辑，仍只能由铅笔打开', async () => {
    vi.mocked(opsApi.fetchPreLinks).mockResolvedValue({
      ...SAMPLE_PRE_VIEW,
      rows: [
        SAMPLE_PRE_VIEW.rows[0],
        { ...SAMPLE_PRE_VIEW.rows[1], salesStatus: '该渠道不售', url: 'https://example.com/retained-na' },
      ],
    });
    renderWorkbench();
    const validCell = await screen.findByTestId('pre-url-cell-L0000001');
    const naCell = screen.getByTestId('pre-url-cell-L0000002');
    fireEvent.keyDown(validCell, { key: 'Enter' });
    fireEvent.keyDown(naCell, { key: 'Enter' });
    expect(screen.queryByTestId('pre-url-input-L0000001')).toBeNull();
    expect(screen.queryByTestId('pre-url-input-L0000002')).toBeNull();
    expect(opsApi.savePreLinks).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('pre-edit-url-L0000002'));
    expect(screen.getByTestId('pre-url-input-L0000002')).toBeTruthy();
  });

  it('品牌组数量使用 body 可读色', async () => {
    renderWorkbench();
    const heading = await screen.findByTestId('pre-brand-HUAWEI');
    const count = heading.querySelector('.lpl-ops-meta') as HTMLElement;
    expect(count.style.color).toBe('rgb(77, 77, 77)');
  });
});

it('链接清单优先显示商品号，保留主机名且不把推荐参数当商品号', () => {
  expect(shortUrl('https://www.amazon.it/Example/dp/B0ABC12345/ref=s?th=1')).toBe('amazon.it · B0ABC12345');
  expect(shortUrl('https://shopee.com.my/product/123/5678?sku=19')).toBe('shopee.com.my · 5678');
  expect(shortUrl('https://shopee.ph/many-words-i.123.5678')).toBe('shopee.ph · 5678');
  expect(shortUrl('https://www.noon.com/uae-en/tablet/N123456V/p/')).toBe('noon.com · N123456V');
  expect(shortUrl('https://www.mercadolibre.com.mx/p/MLM123456')).toBe('mercadolibre.com.mx · MLM123456');
  expect(shortUrl('https://www.dns-shop.ru/product/eb8e4abb8707d9cb/brand-256-gb/')).toBe('dns-shop.ru · eb8e4abb8707d9cb');
  expect(shortUrl('https://www.ozon.ru/product/brand-grey-12345678/?ref=p')).toBe('ozon.ru · 12345678');
  expect(shortUrl('https://www.mvideo.ru/products/phone-12345678')).toBe('mvideo.ru · 12345678');
  expect(shortUrl('https://www.takealot.com/product/PLID123456')).toBe('takealot.com · PLID123456');
  expect(shortUrl('https://other.example.com/product/123/5678')).toBe('other.example.com/product/123/5678');
});
