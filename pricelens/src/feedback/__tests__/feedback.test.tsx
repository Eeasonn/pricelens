// @vitest-environment jsdom
import { useState } from 'react';
import { App, ConfigProvider } from 'antd';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { startAuthSession } from '../../auth/session';
import * as service from '../../data/serviceMode';
import { noteServerAppMode, resetServerAppModeForTest } from '../../appSurface';
import { defaultFilters, FiltersProvider } from '../../state/FiltersContext';
import { feedbackEndpoint, submitFeedback } from '../api';
import { dashboardContext } from '../context';
import { cleanContext, type FeedbackContext } from '../schema';
import FeedbackDrawer from '../FeedbackDrawer';
import ContextEditor from '../ContextEditor';
import FeedbackPage from '../../pages/admin/FeedbackPage';

const id = 'FB-123456ABCDEF';
const submission = { name: '验收同事', employeeId: '00120', category: 'system' as const, issue: '操作体验', description: '保留国家筛选' };
const priceScope: FeedbackContext = {
  page: 'dashboard', section: 'compare',
  filters: { country: 'SG', industry: '穿戴', platforms: ['Shopee'], products: ['Huawei Watch GT 7 Pro'],
    compares: ['Galaxy Watch 9'], granularity: 'week', start: '202644', end: '202651', currency: 'usd' },
};
const response = (body: object, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  vi.spyOn(service, 'isServiceMode').mockReturnValue(true);
  vi.stubEnv('VITE_FEEDBACK_ORIGIN', '');
  window.history.replaceState(null, '', '/?c=SG&secret=never-attach');
  sessionStorage.clear();
  window.localStorage?.clear();
  startAuthSession(Date.now(), { user: '访客', role: 'viewer', guest: true, mode: 'server' });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetServerAppModeForTest();
});

function showForm() {
  const close = vi.fn();
  render(
    <ConfigProvider button={{ autoInsertSpace: false }}>
      <App><FiltersProvider><FeedbackDrawer onClose={close} /></FiltersProvider></App>
    </ConfigProvider>,
  );
  return close;
}

function typeInto(label: string, value: string) {
  fireEvent.change(screen.getByPlaceholderText(label), { target: { value } });
}

function choose(label: RegExp, value: string) {
  const input = screen.getByRole('combobox', { name: label });
  fireEvent.mouseDown(input);
  fireEvent.click(screen.getByText(value, {
    selector: '.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content',
  }));
}

function click(name: string) {
  fireEvent.click(screen.getByText(name));
}

describe('Feedback collection', () => {
  it('captures the product and platform choices displayed in a multi-platform comparison, ignoring other product groups', () => {
    const comparison = { productLabel: 'Samsung Galaxy Watch 8 44mm', platforms: ['Hiraoka', 'Falabella'] };
    const ctx = dashboardContext({ ...defaultFilters, countryCode: 'PE', industry: 'wearable' }, 'platforms', false, comparison);
    expect(ctx).toMatchObject({ page: 'dashboard', section: 'platforms',
      filters: { country: 'PE', industry: '穿戴', products: [comparison.productLabel], platforms: comparison.platforms } });
    expect(ctx.filters).not.toHaveProperty('compares');
    expect(dashboardContext(defaultFilters, 'platforms', false).filters).not.toHaveProperty('platforms');
  });

  it('does not send an implicit page, URL or personal identity, validates required inputs and retries only once per request', async () => {
    const serviceCall = vi.spyOn(service, 'fetchWithTimeout')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(response({ id }));
    showForm();
    expect(screen.getByText(/外部部署的 Beta/)).toBeTruthy();
    expect(screen.queryByLabelText('移除关联')).toBeNull();
    click('提交反馈');
    expect(await screen.findByText('请填写姓名')).toBeTruthy();
    expect(screen.getByText('请填写工号')).toBeTruthy();
    expect(serviceCall).not.toHaveBeenCalled();
    typeInto('请输入姓名', submission.name);
    typeInto('请输入工号', submission.employeeId);
    choose(/问题类型/, submission.issue);
    fireEvent.change(screen.getByRole('textbox', { name: /问题或建议/ }), { target: { value: submission.description } });
    click('带入当前页面');
    expect(screen.getByText(/新加坡 · 穿戴/).textContent).toContain('Watch GT 7 Pro');
    click('移除');
    click('提交反馈');
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('重试'));
    expect(screen.getByDisplayValue('00120')).toBeTruthy();
    click('提交反馈');
    expect(await screen.findByText(id)).toBeTruthy();
    expect(serviceCall).toHaveBeenCalledTimes(2);
    const [url, , init] = serviceCall.mock.calls[0];
    expect(url).toBe('/api/feedback');
    expect(init?.credentials).toBe('same-origin');
    expect(init?.body).toBe(serviceCall.mock.calls[1][2]?.body);
    expect(JSON.parse(String(init?.body))).toEqual({ ...submission, requestId: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(window.location.href).not.toContain('00120');
    expect(JSON.stringify(sessionStorage)).not.toContain('00120');
    expect(JSON.stringify(window.localStorage) ?? '').not.toContain('00120');
  });

  it('retains a page-only choice with no hidden filters, cancels edits, and keeps the entered price currency separate', async () => {
    const serviceCall = vi.spyOn(service, 'fetchWithTimeout').mockResolvedValue(response({ id }));
    showForm();
    typeInto('请输入姓名', submission.name);
    typeInto('请输入工号', submission.employeeId);
    click('价格采集优化');
    choose(/问题类型/, '价格有误');
    fireEvent.change(screen.getByRole('textbox', { name: /问题或建议/ }), { target: { value: '需要核实' } });
    typeInto('商品页显示的价格', '309.50');
    typeInto('请粘贴公开商品页链接', 'https://example.org/item');
    const before = window.location.href;
    click('带入当前页面');
    click('编辑');
    choose(/^具体位置$/, '价格明细');
    click('附带筛选条件');
    click('保存关联');
    expect(screen.getByText('未附带筛选条件')).toBeTruthy();
    click('编辑');
    click('带入当前页面');
    click('取消');
    expect(screen.getByText('价格走势看板 · 产品组 · 价格明细')).toBeTruthy();
    expect(window.location.href).toBe(before);
    click('提交反馈');
    expect(await screen.findByText(id)).toBeTruthy();
    const payload = JSON.parse(String(serviceCall.mock.calls[0][2]?.body));
    expect(payload).toMatchObject({ currency: 'SGD', amount: '309.50', issue: '价格有误', category: 'price' });
    expect(payload.context).toEqual({ page: 'dashboard', section: 'compare', position: '价格明细' });
    expect(JSON.stringify(payload)).not.toContain('never-attach');
  });

  it('supports permitted pages, drops dependent filters and never mutates the original selection', () => {
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'server' });
    let draft: FeedbackContext;
    function Probe() {
      const [value, change] = useState(priceScope);
      draft = value;
      return <ContextEditor value={value} current={priceScope} onChange={change} />;
    }
    render(<Probe />);
    choose(/^国家$/, '阿联酋');
    expect(cleanContext(draft!).filters).toEqual({ country: 'AE', industry: '穿戴', granularity: 'week',
      start: '202644', end: '202651', currency: 'usd' });
    expect(priceScope.filters?.products).toEqual(['Huawei Watch GT 7 Pro']);
    choose(/^页面$/, '国家运营工作台');
    choose(/^子页$/, '采后确认');
    choose(/^问题分类$/, '需换链');
    expect(cleanContext(draft!)).toEqual({ page: 'ops', section: 'post', filters: { issueType: '需换链' } });
    choose(/^页面$/, '数据管理台');
    choose(/^子页$/, '价格明细');
    expect(cleanContext(draft!)).toEqual({ page: 'config', section: 'price' });
    choose(/^子页$/, '反馈管理');
    choose(/^处理组$/, '价格采集组');
    choose(/^处理状态$/, '待回访');
    expect(cleanContext(draft!)).toEqual({ page: 'config', section: 'feedback',
      filters: { ticketTeam: 'price', ticketState: 'followup' } });
    choose(/^子页$/, '账号与权限');
    expect(cleanContext(draft!)).toEqual({ page: 'config', section: 'users' });
  });

  it('blocks unconfigured static collection and sends only credential-free HTTPS to an explicit intake', async () => {
    vi.spyOn(service, 'isServiceMode').mockReturnValue(false);
    const send = vi.spyOn(service, 'fetchWithTimeout').mockResolvedValue(response({ id }));
    showForm();
    expect(screen.getByText(/尚未接通反馈服务/)).toBeTruthy();
    expect(screen.queryByText(/请填写姓名和工号/)).toBeNull();
    expect(screen.getByPlaceholderText('请输入姓名').hasAttribute('disabled')).toBe(true);
    expect(screen.getByPlaceholderText('请输入工号').hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: '提交反馈' }).hasAttribute('disabled')).toBe(true);
    for (const raw of ['', 'http://inbox.example', 'https://name:pw@example.org', 'https://example.org/more']) {
      vi.stubEnv('VITE_FEEDBACK_ORIGIN', raw);
      expect(feedbackEndpoint()).toBeNull();
    }
    expect(send).not.toHaveBeenCalled();
    vi.stubEnv('VITE_FEEDBACK_ORIGIN', 'https://inbox.example/');
    await submitFeedback('a'.repeat(32), submission);
    expect(send.mock.calls[0][0]).toBe('https://inbox.example/api/feedback/public');
    expect(send.mock.calls[0][2]).toMatchObject({ credentials: 'omit', mode: 'cors', redirect: 'error', referrerPolicy: 'no-referrer' });
    vi.spyOn(service, 'isServiceMode').mockReturnValue(true);
    noteServerAppMode('dashboard');
    expect(feedbackEndpoint()).toBe('https://inbox.example/api/feedback/public');
    noteServerAppMode('datatool');
    expect(feedbackEndpoint()).toBe('/api/feedback');
    send.mockResolvedValueOnce(response({ success: true }));
    await expect(submitFeedback('b'.repeat(32), submission)).rejects.toThrow('反馈编号');
  });
});

it('shows contact information in private detail and requires a resolution to mark feedback done', async () => {
  const item = { ...submission, id, status: 'open', team: 'product', created: '2026-12-22T11:12:13Z',
    updated: '2026-12-22T11:12:13Z', page: 'none', country: '', version: 1, history: [] };
  const call = vi.spyOn(service, 'fetchWithTimeout').mockImplementation(async (url, _, init) => {
    if (url.endsWith('/detail')) return response(item);
    if (url.endsWith('/update')) return response({ ...item, ...JSON.parse(String(init?.body)), version: 2,
      history: [{ status: 'done', team: 'product', actor: 'admin', updated: item.updated, note: '已跟进' }] });
    return response({ items: [item], total: 1 });
  });
  render(<App><FeedbackPage /></App>);
  fireEvent.click(await screen.findByRole('button', { name: '处理 ' + id }));
  const dialog = await screen.findByRole('dialog');
  expect(await within(dialog).findByText(/工号 00120/)).toBeTruthy();
  choose(/^处理状态$/, '已完成');
  click('保存处理');
  expect(await screen.findByText('请填写处理结果后再完成反馈。')).toBeTruthy();
  expect(call.mock.calls.some(([url]) => url.endsWith('/update'))).toBe(false);
  fireEvent.change(within(dialog).getByRole('textbox', { name: '处理记录' }), { target: { value: '已跟进' } });
  click('保存处理');
  await waitFor(() => expect(within(dialog).getByText('已跟进')).toBeTruthy());
  expect(JSON.parse(String(call.mock.calls.find(([url]) => url.endsWith('/update'))?.[2]?.body))).toEqual(
    { id, status: 'done', team: 'product', version: 1, note: '已跟进' },
  );
});

it('provides only inbox dropdown filters to the optional page association, omitting free-text search', async () => {
  const call = vi.spyOn(service, 'fetchWithTimeout').mockImplementation(async () => response({ items: [], total: 0 }));
  const onFiltersChange = vi.fn();
  render(<App><FeedbackPage onFiltersChange={onFiltersChange} /></App>);
  choose(/^按处理状态筛选$/, '待处理');
  const input = screen.getByLabelText('搜索反馈');
  fireEvent.change(input, { target: { value: '00120' } });
  fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 });
  await waitFor(() => expect(call.mock.calls.some(([, , init]) => String(init?.body).includes('00120'))).toBe(true));
  expect(onFiltersChange).toHaveBeenLastCalledWith(expect.objectContaining({ ticketState: 'open' }));
  expect(JSON.stringify(onFiltersChange.mock.calls)).not.toContain('00120');
});
