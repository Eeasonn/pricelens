import type { AggMode, CurrencyMode, Granularity } from '../dataModel/types';
import type { Page } from '../state/PageContext';

export const CATEGORIES = { system: '系统功能优化', price: '价格采集优化' };
export const ISSUES = {
  system: ['功能异常', '操作体验', '新增功能', '图表展示', '导出报告', '其他'],
  price: ['价格有误', '缺价补采', '新增覆盖', '链接失效', '采集频率', '其他'],
};
export type FeedbackCategory = keyof typeof CATEGORIES;

export const PAGE_NAMES: Record<Page, string> = {
  dashboard: '价格走势看板', config: '数据管理台', ops: '国家运营工作台',
};
export const VIEWS: Record<Page, Record<string, string>> = {
  dashboard: { compare: '产品组', brand: '品牌组', placement: '价格摆位', merged: '合并单图', platforms: '多平台对比' },
  config: {
    tree: '产品覆盖', benchmark: '竞品对标', sales: '销量明细', promo: '大促档期', price: '价格明细',
    master: '国家与基础表', brands: '对比品牌顺序', analytics: '访问运营', feedback: '反馈管理',
    users: '账号与权限', backups: '备份恢复',
  },
  ops: { pre: '产品与链接', post: '采后确认' },
};
export const ADMIN_ONLY = ['analytics', 'feedback', 'users', 'backups'];
export const TICKET_STATES = { open: '待处理', working: '处理中', followup: '待回访', done: '已完成' };
export const TICKET_TEAMS = { product: '产品开发组', price: '价格采集组' };
export const TICKET_PAGES = { ...PAGE_NAMES, none: '未关联页面' };
export const UNITS = { week: '周', month: '月', quarter: '季' };
export const CURRENCIES = { usd: '美元', local: '本币', dual: '双币' };
export const AGGREGATIONS = { avg: '平均价', min: '最低价' };

export interface FeedbackFilters {
  country?: string;
  industry?: string;
  platforms?: string[];
  brands?: string[];
  products?: string[];
  compares?: string[];
  currency?: CurrencyMode | 'dual';
  granularity?: Granularity;
  start?: string;
  end?: string;
  priceType?: string;
  aggregation?: AggMode;
  issueType?: string;
  reviewStatus?: string;
  linkStatus?: string;
  ticketState?: keyof typeof TICKET_STATES;
  ticketTeam?: keyof typeof TICKET_TEAMS;
  ticketCategory?: FeedbackCategory;
  ticketPage?: keyof typeof TICKET_PAGES;
}

// Never include the page URL, account, hidden draft, query text or unreviewed DOM data.
export interface FeedbackContext {
  page: Page;
  section?: string;
  position?: string;
  filters?: FeedbackFilters;
}

export interface Submission {
  name: string;
  employeeId: string;
  category: FeedbackCategory;
  issue: string;
  description: string;
  amount?: string;
  currency?: string;
  productUrl?: string;
  context?: FeedbackContext;
}

export function optionsFor<T extends string>(labels: Record<T, string>) {
  return (Object.keys(labels) as T[]).map(value => ({ value, label: labels[value] }));
}

export function displayPeriod(value: string, unit: Granularity = 'week'): string {
  return unit === 'week' ? value.slice(0, 4) + ' W' + value.slice(4) : value.slice(0, 4) + ' ' + value.slice(4);
}

export function contextTitle(context?: FeedbackContext): string {
  if (!context) return '未关联页面';
  return [PAGE_NAMES[context.page], VIEWS[context.page][context.section ?? ''], context.position].filter(Boolean).join(' · ');
}

export function describeFilters(filters: FeedbackFilters | undefined, countryName: (cc: string) => string): string {
  if (!filters) return '未附带筛选条件';
  const f = filters;
  const period = f.start && f.start === f.end
    ? displayPeriod(f.start, f.granularity)
    : [f.start && '从 ' + displayPeriod(f.start, f.granularity), f.end && '至 ' + displayPeriod(f.end, f.granularity)].filter(Boolean).join(' ');
  return [
    f.country && countryName(f.country), f.industry, f.platforms?.join('、'), f.brands?.join('、'),
    f.products?.join('、'), f.compares?.length && '对标 ' + f.compares.join('、'),
    f.granularity && '按' + UNITS[f.granularity], period,
    f.currency && CURRENCIES[f.currency], f.priceType, f.aggregation && AGGREGATIONS[f.aggregation],
    f.issueType, f.reviewStatus, f.linkStatus,
    f.ticketState && TICKET_STATES[f.ticketState], f.ticketTeam && TICKET_TEAMS[f.ticketTeam],
    f.ticketCategory && CATEGORIES[f.ticketCategory], f.ticketPage && TICKET_PAGES[f.ticketPage],
  ].filter(Boolean).join(' · ') || '未附带筛选条件';
}

export function cleanContext(input: FeedbackContext): FeedbackContext {
  const { filters, ...page } = input;
  const selected = Object.entries(filters ?? {}).filter(([, v]) => Array.isArray(v) ? v.length : Boolean(v));
  return selected.length ? { ...page, filters: Object.fromEntries(selected) } : page;
}
