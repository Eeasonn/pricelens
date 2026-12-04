// ============================================================
// 数据管理台 · 对比品牌顺序（2026-12-01，Eason：前端不留任何品牌逻辑，全部改成后台配置）。
// 「对比品牌配置」表可编辑：一行 = 一条顺序规则——国家 / 产业 留空 = 通配；品牌顺序 = 产品树 /
// 选品器 / 总览竞品列的品牌列序。取用时最具体的规则生效（国家+产业 → 国家 → 产业 → 全部），没有配置
// 的品牌排在后面按字母序。保存同大促表：批量提交 → 重取数据包 → 产品树与选品器、总览即时按新顺序排。
// 风格同 2026-12-02 管理台整改：AdminProvider（filterBarTheme）、size="small"、国家显示中文名
// （表里存国家编码）、行ID 不作为列内容。决策见 .impeccable/surfaces/admin-brand-order.md。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, App, Button, Input, Select, Space, Table, Tooltip } from 'antd';
import { ArrowDownOutlined, ArrowUpOutlined, CloseOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { dimProduct } from '../../data';
import { apiErrorText, fetchAllRows, refreshNote, type TableRow } from '../../data/adminApi';
import { color, radius, space } from '../../theme/tokens';
import BrandDot, { brandLabelOf } from '../../components/BrandMark';
import { AdminCard, AdminProvider, DirtyBar, StatusTag, adminFont, countryNameOf, countryOptions, dirtyRowClass, errorRowClass, formatInt } from './adminUi';
import { rowKeyOf, useDraftRows } from './useDraftRows';
import TableQuickIO from './TableQuickIO';
// 管理台的产业名录与默认产业只有 adminIndustries 一份（审计 C-33）
import { ADMIN_INDUSTRIES, DEFAULT_ADMIN_INDUSTRY } from './adminIndustries';

/** 表里的分隔符；读时容忍导入文件里的英文逗号 / 分号 / 竖线（与服务器 split_brands 同一口径） */
const SEP = '、';
const parse = (v: unknown): string[] => String(v ?? '').split(/[、,，;；/|]+/).map((x) => x.trim()).filter(Boolean);

const INDUSTRY_OPTIONS = ADMIN_INDUSTRIES.map((x) => ({ value: x, label: x }));

export default function BrandOrderPage({ canEdit }: { canEdit: boolean }) {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [countryFilter, setCountryFilter] = useState<string>('__all');
  const [industryFilter, setIndustryFilter] = useState<string>(DEFAULT_ADMIN_INDUSTRY);
  const [searchQuery, setSearchQuery] = useState('');
  const draft = useDraftRows('对比品牌配置');
  const co = useMemo(() => new Map(countryOptions().map((o, i) => [o.value, i])), []);
  const reqIdRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++reqIdRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const r = await fetchAllRows('对比品牌配置');
      if (seq !== reqIdRef.current) return;
      draft.setBase(
        [...r.rows].sort((a, b) => {
          const ca = a['国家编码'] ? co.get(a['国家编码']) ?? 1e9 : -1;
          const cb = b['国家编码'] ? co.get(b['国家编码']) ?? 1e9 : -1;
          return ca - cb || INDUSTRY_OPTIONS.findIndex((o) => o.value === a['产业']) - INDUSTRY_OPTIONS.findIndex((o) => o.value === b['产业']);
        }),
      );
    } catch (e) {
      if (seq !== reqIdRef.current) return;
      setLoadError(apiErrorText(e));
    } finally {
      if (seq === reqIdRef.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const countries = useMemo(() => countryOptions(), []);
  /** 可选品牌 = 产品树里的竞品品牌（我司品牌在产品树里恒排最前，不参与排序） */
  const brands = useMemo(() => [...new Set(dimProduct.filter((p) => !p.is_own).map((p) => p.brand))].sort((a, b) => a.localeCompare(b, 'en')), []);

  const onSave = async (): Promise<void> => {
    const r = await draft.save(`管理台-对比品牌配置（${draft.count} 处）`);
    if (r.ok) {
      const refreshed = r.refreshed;
      const tail = refreshed ? (refreshed.ok ? '；产品树、选品器与总览的品牌顺序已刷新' : refreshNote(refreshed)) : '';
      const text = `已保存，备份编号 ${r.backupId ?? '—'}${tail}`;
      if (refreshed && !refreshed.ok) message.warning(text);
      else message.success(text);
      await load();
    }
  };
  const onImported = async (): Promise<void> => {
    if (draft.count > 0 && !window.confirm(`有 ${draft.count} 处未保存的修改，导入刷新后将丢失。确定刷新？`)) return;
    await load();
  };
  const addRow = (): void => {
    // 新增行默认继承当前国家/产业筛选，避免在默认筛选（如「手机」）下新行被立刻滤掉（C-60）
    const nextCountry = countryFilter !== '__all' && countryFilter !== '__wildcard' ? countryFilter : '';
    // 产业筛选只有「具体产业 / 默认通配」两种值（下拉里没有「全部产业」，C-58 待 Eason 定）
    const nextIndustry = industryFilter !== '__wildcard' ? industryFilter : '';
    draft.add({ 国家编码: nextCountry, 产业: nextIndustry, 品牌顺序: '', 备注: '' });
    if (searchQuery.trim()) setSearchQuery('');
  };

  const setOrder = (r: TableRow, list: string[]): void => draft.edit(rowKeyOf(r), { 品牌顺序: list.join(SEP) });
  const move = (r: TableRow, i: number, delta: -1 | 1): void => {
    const list = parse(r['品牌顺序']);
    const j = i + delta;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    setOrder(r, list);
  };

  const statusOf = (r: TableRow) => {
    const k = rowKeyOf(r);
    const res = draft.results.get(k);
    if (res?.status === 'error') return <Tooltip title={res.reasons.join('；')}><StatusTag tone="error">错误</StatusTag></Tooltip>;
    if (k.startsWith('__new_')) return <StatusTag tone="new">新增</StatusTag>;
    if (draft.dirtyKeys.has(k)) return <StatusTag tone="dirty">未保存</StatusTag>;
    return null;
  };

  const iconBtn = (label: string, icon: ReactNode, disabled: boolean, onClick: () => void) => (
    <Button type="text" size="small" disabled={disabled} icon={icon} aria-label={label} onClick={onClick} style={{ minWidth: 0, width: 20, height: 20 }} />
  );

  const orderCell = (v: unknown, r: TableRow) => {
    const list = parse(v);
    if (!canEdit) return list.length ? list.map((b) => brandLabelOf(b)).join(SEP) : '（空）';
    return (
      <Space size={space.xs} wrap>
        {list.map((b, i) => (
          <span
            key={b}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              height: 24,
              padding: `0 ${space.xs}px 0 ${space.sm}px`,
              borderRadius: radius.pill,
              border: `1px solid ${color.hairline}`,
              background: color.canvasSoft2,
              fontSize: adminFont.body,
              color: color.ink,
            }}
          >
            {/* 品牌一律显示名（Huawei），表键（HUAWEI）只进 aria-label / title */}
            <BrandDot brand={b} />
            <span title={b}>{brandLabelOf(b)}</span>
            {iconBtn(`上移 ${brandLabelOf(b)}`, <ArrowUpOutlined />, i === 0, () => move(r, i, -1))}
            {iconBtn(`下移 ${brandLabelOf(b)}`, <ArrowDownOutlined />, i === list.length - 1, () => move(r, i, 1))}
            {iconBtn(`移除 ${brandLabelOf(b)}`, <CloseOutlined />, false, () => setOrder(r, list.filter((x) => x !== b)))}
          </span>
        ))}
        <Select
          size="small"
          value={null}
          placeholder="+ 品牌"
          aria-label="添加品牌"
          showSearch
          optionFilterProp="label"
          options={brands.filter((b) => !list.includes(b)).map((b) => ({ value: b, label: brandLabelOf(b), title: b }))}
          onChange={(b: string) => setOrder(r, [...list, b])}
          style={{ width: 112 }}
          popupMatchSelectWidth={160}
        />
      </Space>
    );
  };

  const shownRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return draft.rows.filter((r) => {
      if (countryFilter === '__wildcard' && (r['国家编码'] ?? '') !== '') return false;
      if (countryFilter !== '__all' && countryFilter !== '__wildcard' && (r['国家编码'] ?? '') !== countryFilter) return false;
      if (industryFilter === '__wildcard' && (r['产业'] ?? '') !== '') return false;
      if (industryFilter !== '__wildcard' && (r['产业'] ?? '') !== industryFilter) return false;
      if (!q) return true;
      const ccName = r['国家编码'] ? countryNameOf(r['国家编码']) : '全部国家';
      const brandsText = parse(r['品牌顺序']).map((b) => `${b} ${brandLabelOf(b)}`).join(' ');
      return (
        ccName.toLowerCase().includes(q) ||
        (r['国家编码'] ?? '').toLowerCase().includes(q) ||
        (r['产业'] ?? '').toLowerCase().includes(q) ||
        brandsText.toLowerCase().includes(q) ||
        (r['备注'] ?? '').toLowerCase().includes(q)
      );
    });
  }, [draft.rows, countryFilter, industryFilter, searchQuery]);

  return (
    <AdminProvider>
      <AdminCard
        title="对比品牌顺序"
        extra={
          <Space size={space.xs} wrap>
            {canEdit && (
              <Button size="small" type="primary" icon={<PlusOutlined />} onClick={addRow}>
                新增规则
              </Button>
            )}
            <TableQuickIO table="对比品牌配置" canEdit={canEdit} unsavedCount={draft.count} onImported={onImported} />
          </Space>
        }
      >
        {/* 筛选条 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: space.sm,
            flexWrap: 'wrap',
            paddingBottom: space.md,
            marginBottom: space.md,
            borderBottom: `1px solid ${color.hairline}`,
          }}
        >
          <Select
            size="small"
            popupMatchSelectWidth={false}
            aria-label="按国家筛选"
            value={countryFilter}
            onChange={setCountryFilter}
            style={{ width: 128 }}
            showSearch
            optionFilterProp="label"
            options={[{ value: '__all', label: '全部国家（含通配）' }, { value: '__wildcard', label: '仅国家通配' }, ...countries]}
          />
          <Select
            size="small"
            popupMatchSelectWidth={false}
            aria-label="按产业筛选"
            value={industryFilter}
            onChange={setIndustryFilter}
            style={{ width: 96 }}
            options={[...INDUSTRY_OPTIONS, { value: '__wildcard', label: '默认通配' }]}
          />
          <Input
            allowClear
            size="small"
            aria-label="搜索品牌顺序规则"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder="搜索国家 / 品牌 / 备注"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ width: 184 }}
          />
          <span className="tnum" style={{ marginLeft: 'auto', fontSize: adminFont.note, color: color.mute }}>
            共 {formatInt(shownRows.length)} / {formatInt(draft.rows.length)} 条规则
          </span>
        </div>

        <div style={{ marginBottom: space.md, fontSize: adminFont.note, color: color.mute }} data-testid="brand-order-hint">
          产品树、选品器、总览竞品列的品牌顺序读这张表；国家 / 产业留空 = 通配，最具体的规则生效，没进规则的品牌按字母序排后。
        </div>
        {canEdit && <DirtyBar count={draft.count} saving={draft.saving} onSave={() => void onSave()} onDiscard={draft.discard} />}
        {draft.error && <Alert type="error" showIcon message={draft.error} style={{ marginBottom: space.md }} />}
        {loadError && <Alert type="error" showIcon message={`对比品牌配置读取失败：${loadError}`} style={{ marginBottom: space.md }} />}
        <Table<TableRow>
          className="lpl-admin-table"
          size="small"
          loading={loading}
          rowKey={rowKeyOf}
          dataSource={shownRows}
          pagination={false}
          rowClassName={(r) => (draft.results.get(rowKeyOf(r))?.status === 'error' ? errorRowClass : draft.dirtyKeys.has(rowKeyOf(r)) ? dirtyRowClass : '')}
          locale={{ emptyText: '没有配置：所有品牌按字母序' }}
          columns={[
            {
              title: '国家',
              dataIndex: '国家编码',
              width: 160,
              render: (v: string, r) =>
                canEdit ? (
                  <Select
                    size="small"
                    value={v}
                    options={[{ value: '', label: '全部国家' }, ...countries]}
                    onChange={(cc) => draft.edit(rowKeyOf(r), { 国家编码: cc })}
                    style={{ width: 140 }}
                    aria-label="国家"
                    popupMatchSelectWidth={160}
                    showSearch
                    optionFilterProp="label"
                  />
                ) : (
                  v ? countryNameOf(v) : '全部国家'
                ),
            },
            {
              title: '产业',
              dataIndex: '产业',
              width: 120,
              render: (v: string, r) =>
                canEdit ? (
                  <Select
                    size="small"
                    value={v}
                    options={[{ value: '', label: '默认通配' }, ...INDUSTRY_OPTIONS]}
                    onChange={(x) => draft.edit(rowKeyOf(r), { 产业: x })}
                    style={{ width: 104 }}
                    aria-label="产业"
                    popupMatchSelectWidth={140}
                  />
                ) : (
                  v || '默认通配'
                ),
            },
            { title: '品牌顺序', dataIndex: '品牌顺序', render: (v: unknown, r) => orderCell(v, r) },
            {
              title: '备注',
              dataIndex: '备注',
              width: 260,
              render: (v: string, r) => (canEdit ? <Input size="small" value={v} onChange={(e) => draft.edit(rowKeyOf(r), { 备注: e.target.value })} aria-label="备注" /> : v),
            },
            { title: '状态', key: 'st', width: 76, render: (_: unknown, r) => statusOf(r) },
            ...(canEdit
              ? [
                  {
                    title: '操作',
                    key: 'op',
                    width: 60,
                    render: (_: unknown, r: TableRow) => <Button size="small" type="text" danger icon={<CloseOutlined />} aria-label="删除" onClick={() => draft.remove(rowKeyOf(r))} />,
                  },
                ]
              : []),
          ]}
        />
      </AdminCard>
    </AdminProvider>
  );
}
