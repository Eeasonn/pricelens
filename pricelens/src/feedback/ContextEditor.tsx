import { useState } from 'react';
import { Button, Checkbox, Select } from 'antd';
import { AimOutlined } from '@ant-design/icons';
import { canAccessAdmin, canUseAdminViews } from '../access/role';
import { hasDashboardSurface } from '../appSurface';
import { useAuthSession } from '../auth/session';
import { dimChannel, dimProduct, dimRegion, dimTime } from '../data';
import { INDUSTRY_LABELS } from '../dataModel/scope';
import { isServiceMode } from '../data/serviceMode';
import { countryName, optionName, uniqueStrings } from './context';
import {
  ADMIN_ONLY, AGGREGATIONS, CATEGORIES, cleanContext, contextTitle, CURRENCIES, describeFilters, displayPeriod,
  TICKET_PAGES, TICKET_STATES, TICKET_TEAMS,
  optionsFor, PAGE_NAMES, UNITS, VIEWS, type FeedbackContext, type FeedbackFilters,
} from './schema';

export function ContextPreview({ value }: { value: FeedbackContext }) {
  return (
    <div className="pa-feedback-preview">
      <strong>{contextTitle(value)}</strong>
      <div>{describeFilters(value.filters, countryName)}</div>
    </div>
  );
}

type Option = { label: string; value: string };
const options = (values: string[]): Option[] => uniqueStrings(values).map(value => ({ value, label: value }));

function Single<T extends string>({ label, value, choices, onChange, required, placeholder }: {
  label: string;
  value?: T;
  choices: { label: string; value: T }[];
  onChange: (next?: T) => void;
  required?: boolean;
  placeholder?: string;
}) {
  return (
    <div className="pa-feedback-field">
      <span>{label}</span>
      <Select<T> aria-label={label} options={choices} allowClear={!required} value={value}
        placeholder={placeholder ?? '不限'} showSearch optionFilterProp="label" onChange={onChange} />
    </div>
  );
}

function Multi({ label, value, choices, onChange }: {
  label: string; value?: string[]; choices: string[]; onChange: (next?: string[]) => void;
}) {
  return (
    <div className="pa-feedback-field">
      <span>{label}</span>
      <Select<string[]> mode="tags" aria-label={label} allowClear value={value ?? []}
        maxTagCount={3} maxCount={64} placeholder="选择或输入后回车" options={options(choices)}
        optionFilterProp="label" onChange={next => onChange(next.length ? next : undefined)} />
    </div>
  );
}

export default function ContextEditor({ value, current, onChange }: {
  value: FeedbackContext; current: FeedbackContext; onChange: (value: FeedbackContext) => void;
}) {
  const session = useAuthSession();
  const [remembered, setRemembered] = useState<FeedbackFilters>();
  const admin = isServiceMode() && session?.role === 'admin';
  const management = canAccessAdmin(session?.role ?? null);
  const pages = optionsFor(PAGE_NAMES).filter(({ value: key }) =>
    key === 'dashboard' ? hasDashboardSurface() : management && (key !== 'ops' || isServiceMode()));
  const { page, section, filters } = value;
  const dashboard = page === 'dashboard';
  const ops = page === 'ops';
  const config = page === 'config';
  const sections = optionsFor(VIEWS[page]).filter(({ value: key }) =>
    (!ADMIN_ONLY.includes(key) || admin) && (key !== 'merged' || canUseAdminViews(session)));
  const inbox = config && section === 'feedback';
  const canFilter = inbox || !(config && ADMIN_ONLY.includes(section ?? ''));
  const f = filters ?? {};
  const patch = (update: Partial<FeedbackFilters>) => onChange({ ...value, filters: { ...f, ...update } });
  const countries = dimRegion.filter(r => r.enabled).map(r => ({ label: r.country_name, value: r.country_code }));
  const platforms = dimChannel.filter(ch => !f.country || ch.country_code === f.country).map(ch => ch.platform);
  const products = dimProduct.filter(p => (!f.country || p.countries.includes(f.country)) &&
    (!f.industry || INDUSTRY_LABELS[p.industry] === f.industry));
  const models = products.filter(p => !f.brands?.length || f.brands.includes(p.brand)).map(optionName);
  const unit = f.granularity ?? 'week';
  const periods = options(dimTime.map(t => unit === 'week' ? t.week_id : unit === 'month' ? t.month_id : t.quarter_id))
    .map(({ value: id }) => ({ value: id, label: displayPeriod(id, unit) })).reverse();
  const timeAllowed = dashboard || (ops && section === 'post') || (config && ['price', 'sales', 'promo'].includes(section ?? ''));
  const onSection = (key?: string) => {
    setRemembered(undefined);
    // Dashboard views share filters. Unrelated admin sections and ops tabs do not.
    const shared = !filters ? undefined
      : config && key === 'feedback' ? { country: f.country }
      : ADMIN_ONLY.includes(key ?? '') ? undefined
      : dashboard ? {
          ...filters,
          currency: key !== 'placement' && f.currency === 'dual' ? undefined : f.currency,
          compares: key === 'platforms' ? undefined : f.compares,
          products: key === 'platforms' && (f.products?.length ?? 0) > 1 ? undefined : f.products,
        }
      : { country: f.country, industry: f.industry };
    onChange({ page, section: key, filters: shared });
  };

  return (
    <div className="pa-feedback-editor">
      <div className="pa-feedback-line">
        <strong>关联位置</strong>
        <Button type="link" size="small" icon={<AimOutlined />} onClick={() => {
          setRemembered(undefined);
          onChange(current);
        }}>带入当前页面</Button>
      </div>
      <div className="pa-feedback-pair">
        <Single label="页面" required choices={pages} value={page} onChange={key => {
          if (key && key !== page) {
            setRemembered(undefined);
            onChange({ page: key, filters: filters ? {} : undefined });
          }
        }} />
        <Single label={dashboard ? '视图' : '子页'} choices={sections} value={section}
          placeholder="整个页面" onChange={onSection} />
      </div>
      <Single label="具体位置" value={value.position} placeholder="不限位置"
        choices={options(dashboard ? ['筛选栏', '价格走势', '价格明细'] : ['筛选栏', '数据表格', '操作区'])}
        onChange={position => onChange({ ...value, position })} />
      {canFilter && (
        <div className="pa-feedback-line pa-feedback-divider">
          <Checkbox checked={Boolean(filters)} onChange={e => {
            if (!e.target.checked) setRemembered(filters);
            onChange({ ...value, filters: e.target.checked ? remembered ?? {} : undefined });
          }}>附带筛选条件</Checkbox>
          {filters && <Button type="link" size="small" onClick={() => {
            setRemembered(undefined);
            onChange({ ...value, filters: {} });
          }}>清空筛选</Button>}
        </div>
      )}
      {filters && inbox && (
        <div className="pa-feedback-pair">
          <Single label="国家" value={f.country} choices={countries} onChange={country => patch({ country })} />
          <Single label="处理状态" value={f.ticketState} choices={optionsFor(TICKET_STATES)}
            onChange={ticketState => patch({ ticketState })} />
          <Single label="反馈类型" value={f.ticketCategory} choices={optionsFor(CATEGORIES)}
            onChange={ticketCategory => patch({ ticketCategory })} />
          <Single label="处理组" value={f.ticketTeam} choices={optionsFor(TICKET_TEAMS)}
            onChange={ticketTeam => patch({ ticketTeam })} />
          <Single label="工单关联页面" value={f.ticketPage} choices={optionsFor(TICKET_PAGES)}
            onChange={ticketPage => patch({ ticketPage })} />
        </div>
      )}
      {filters && canFilter && !inbox && (
        <>
          <div className="pa-feedback-pair">
            <Single label="国家" value={f.country} choices={countries} onChange={country =>
              patch({ country, platforms: undefined, brands: undefined, products: undefined, compares: undefined })} />
            <Single label="产业" value={f.industry} choices={options(Object.values(INDUSTRY_LABELS))} onChange={industry =>
              patch({ industry, brands: undefined, products: undefined, compares: undefined })} />
          </div>
          {(!config || section === 'price' || section === 'promo') &&
            <Multi label="平台" choices={platforms} value={f.platforms} onChange={platforms => patch({ platforms })} />}
          {section !== 'promo' && (
            <>
              <Multi label="品牌" choices={products.map(p => p.brand)} value={f.brands}
                onChange={brands => patch({ brands, products: undefined })} />
              <Multi label="产品与配置" choices={models} value={f.products} onChange={products => patch({ products })} />
            </>
          )}
          {dashboard && section !== 'platforms' && <Multi label="对标产品" choices={products.map(optionName)} value={f.compares}
            onChange={compares => patch({ compares })} />}
          {timeAllowed && (
            <>
              {dashboard && (
                <div className="pa-feedback-pair">
                  <Single label="时间粒度" value={unit} required choices={optionsFor(UNITS)} onChange={granularity =>
                    patch({ granularity, start: undefined, end: undefined, aggregation: undefined })} />
                  <Single label="显示币种" value={f.currency}
                    choices={optionsFor(CURRENCIES).filter(o => o.value !== 'dual' || section === 'placement')}
                    onChange={currency => patch({ currency })} />
                </div>
              )}
              <div className="pa-feedback-pair">
                <Single label="开始时间" value={f.start} choices={periods} onChange={start =>
                  patch({ start, end: start && f.end && start > f.end ? undefined : f.end, granularity: unit })} />
                <Single label="结束时间" value={f.end} choices={periods.filter(o => !f.start || o.value >= f.start)}
                  onChange={end => patch({ end, granularity: unit })} />
              </div>
            </>
          )}
          {dashboard && (
            <div className="pa-feedback-pair">
              <Single label="价格类型" value={f.priceType} choices={options(['折后价', 'RRP', '折后价与 RRP'])}
                onChange={priceType => patch({ priceType })} />
              {unit !== 'week' && <Single label="汇总方式" value={f.aggregation} choices={optionsFor(AGGREGATIONS)}
                onChange={aggregation => patch({ aggregation })} />}
            </div>
          )}
          {ops && section === 'pre' && <Single label="链接范围" value={f.linkStatus}
            choices={options(['链接清单', '全部产品'])} onChange={linkStatus => patch({ linkStatus })} />}
          {ops && section === 'post' && (
            <div className="pa-feedback-pair">
              <Single label="问题分类" value={f.issueType} choices={options(['需换链', '缺货', '异常价'])}
                onChange={issueType => patch({ issueType })} />
              <Single label="确认状态" value={f.reviewStatus} choices={options(['待确认', '已处理'])}
                onChange={reviewStatus => patch({ reviewStatus })} />
            </div>
          )}
        </>
      )}
      <div className="pa-feedback-divider">
        <div className="pa-feedback-caption">将随反馈提交</div>
        <ContextPreview value={cleanContext(value)} />
      </div>
    </div>
  );
}
