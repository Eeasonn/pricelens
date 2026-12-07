// ============================================================
// 数据管理台 · 对比品牌顺序（2026-12-07 需求第 5 条重构）：
// 「对比品牌配置」表改为 6 列：行ID, 国家编码(可空=产业默认), 产业(必填), 排序(1/2/3/4), 品牌, 备注。
//  · 不允许「国家编码」和「产业」同时为空；未填国家时代表该产业默认顺位，供未单独配置国家沿用；
//  · 未在配置表列出的竞品品牌不会缺失：排在已配置品牌之后按首字母顺序排列；
//  · 支持组内上移/下移或直接修改序号，保存即重取数据包刷新产品树与选品器。
// 决策见 .impeccable/surfaces/admin-brand-order.md。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Input, Select, Space, Table, Tooltip } from 'antd';
import { ArrowDownOutlined, ArrowUpOutlined, CloseOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { dimProduct } from '../../data';
import { useConfigVersion } from '../../state/benchmark';
import { INDUSTRY_LABELS } from '../../dataModel/scope';
import { apiErrorText, fetchAllRows, refreshNote, type TableRow } from '../../data/adminApi';
import { color, radius, space } from '../../theme/tokens';
import BrandDot, { brandLabelOf } from '../../components/BrandMark';
import { AdminFilterBar, AdminPageHeader, AdminProvider, DirtyBar, ReadOnlyEditCell, StatusTag, adminFont, countryNameOf, countryOptions, dirtyRowClass, errorRowClass, formatInt } from './adminUi';
import { rowKeyOf, useDraftRows } from './useDraftRows';
import TableQuickIO from './TableQuickIO';
import { ADMIN_INDUSTRIES, DEFAULT_ADMIN_INDUSTRY } from './adminIndustries';

const INDUSTRY_OPTIONS = ADMIN_INDUSTRIES.map((x) => ({ value: x, label: x }));

const rankNum = (v: unknown): number => {
  const n = Number(String(v ?? '').trim());
  return Number.isInteger(n) && n > 0 ? n : 999999;
};

export default function BrandOrderPage({ canEdit }: { canEdit: boolean }) {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [countryFilter, setCountryFilter] = useState<string>('__all');
  const [industryFilter, setIndustryFilter] = useState<string>(DEFAULT_ADMIN_INDUSTRY);
  const [searchQuery, setSearchQuery] = useState('');
  const draft = useDraftRows('对比品牌配置');
  const configVersion = useConfigVersion();
  const co = useMemo(() => new Map(countryOptions().map((o, i) => [o.value, i])), [configVersion]);
  const reqIdRef = useRef(0);

  const sortTableRows = useCallback(
    (rows: TableRow[]) =>
      [...rows].sort((a, b) => {
        const ccA = (a['国家编码'] ?? '').trim();
        const ccB = (b['国家编码'] ?? '').trim();
        const ca = ccA ? co.get(ccA) ?? 1e9 : -1;
        const cb = ccB ? co.get(ccB) ?? 1e9 : -1;
        if (ca !== cb) return ca - cb;
        const ia = ADMIN_INDUSTRIES.indexOf((a['产业'] ?? '').trim());
        const ib = ADMIN_INDUSTRIES.indexOf((b['产业'] ?? '').trim());
        if (ia !== ib) return ia - ib;
        const ra = rankNum(a['排序']);
        const rb = rankNum(b['排序']);
        if (ra !== rb) return ra - rb;
        return (a['品牌'] ?? '').localeCompare(b['品牌'] ?? '', 'en');
      }),
    [co],
  );

  const load = useCallback(async () => {
    const seq = ++reqIdRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const r = await fetchAllRows('对比品牌配置');
      if (seq !== reqIdRef.current) return;
      draft.setBase(sortTableRows(r.rows));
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

  const countries = useMemo(() => countryOptions(), [configVersion]);

  /** 竞品品牌池（按当前筛选产业优先，空则取全库竞品品牌，末尾按首字母排序） */
  const brands = useMemo(() => {
    const inInd = dimProduct.filter((p) => !p.is_own && (INDUSTRY_LABELS[p.industry] ?? p.industry) === industryFilter).map((p) => p.brand);
    const pool = inInd.length ? inInd : dimProduct.filter((p) => !p.is_own).map((p) => p.brand);
    return [...new Set(pool)].sort((a, b) => a.localeCompare(b, 'en'));
  }, [configVersion, industryFilter]);

  const onSave = async (): Promise<void> => {
    const r = await draft.save(`管理台-对比品牌配置（${draft.count} 处）`);
    if (r.ok) {
      const refreshed = r.refreshed;
      const tail = refreshed ? (refreshed.ok ? '；产品树、选品器与默认呈现的品牌顺位已刷新' : refreshNote(refreshed)) : '';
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

  const scopeKeyOf = (r: TableRow): string => `${(r['国家编码'] ?? '').trim()}\u001f${(r['产业'] ?? '').trim()}`;

  const groupRowsFor = (r: TableRow): TableRow[] => {
    const sk = scopeKeyOf(r);
    return sortTableRows(draft.rows.filter((x) => scopeKeyOf(x) === sk));
  };

  const addRow = (): void => {
    const nextCountry = countryFilter !== '__all' && countryFilter !== '__wildcard' ? countryFilter : '';
    const nextIndustry = industryFilter || DEFAULT_ADMIN_INDUSTRY;
    const siblingRanks = draft.rows
      .filter((r) => (r['国家编码'] ?? '').trim() === nextCountry && (r['产业'] ?? '').trim() === nextIndustry)
      .map((r) => rankNum(r['排序']))
      .filter((n) => n < 999999);
    const nextRank = (siblingRanks.length ? Math.max(...siblingRanks) : 0) + 1;
    const usedBrands = new Set(
      draft.rows
        .filter((r) => (r['国家编码'] ?? '').trim() === nextCountry && (r['产业'] ?? '').trim() === nextIndustry)
        .map((r) => (r['品牌'] ?? '').trim())
        .filter(Boolean),
    );
    const firstUnused = brands.find((b) => !usedBrands.has(b)) ?? '';
    draft.add({
      国家编码: nextCountry,
      产业: nextIndustry,
      排序: String(nextRank),
      品牌: firstUnused,
      备注: '',
    });
    if (searchQuery.trim()) setSearchQuery('');
  };

  const moveRow = (r: TableRow, delta: -1 | 1): void => {
    const grp = groupRowsFor(r);
    const rk = rowKeyOf(r);
    const idx = grp.findIndex((x) => rowKeyOf(x) === rk);
    const j = idx + delta;
    if (idx < 0 || j < 0 || j >= grp.length) return;
    const reordered = [...grp];
    const [picked] = reordered.splice(idx, 1);
    reordered.splice(j, 0, picked);

    const updatedByKey = new Map<string, TableRow>();
    const changedKeys: string[] = [];
    reordered.forEach((row, i) => {
      const nextSort = String(i + 1);
      const k = rowKeyOf(row);
      if ((row['排序'] ?? '').trim() !== nextSort) {
        updatedByKey.set(k, { ...row, 排序: nextSort });
        changedKeys.push(k);
      }
    });
    if (!changedKeys.length) return;
    const nextAll = draft.rows.map((row) => updatedByKey.get(rowKeyOf(row)) ?? row);
    draft.reorder(nextAll, changedKeys);
  };

  const shownRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = draft.rows.filter((r) => {
      const cc = (r['国家编码'] ?? '').trim();
      const ind = (r['产业'] ?? '').trim();
      if (countryFilter === '__wildcard' && cc !== '') return false;
      if (countryFilter !== '__all' && countryFilter !== '__wildcard' && cc !== countryFilter) return false;
      if (industryFilter && ind !== industryFilter) return false;
      if (!q) return true;
      const ccName = cc ? countryNameOf(cc) : '产业默认';
      const brandTxt = `${r['品牌'] ?? ''} ${brandLabelOf(r['品牌'] ?? '')}`;
      return (
        ccName.toLowerCase().includes(q) ||
        cc.toLowerCase().includes(q) ||
        ind.toLowerCase().includes(q) ||
        String(r['排序'] ?? '').toLowerCase().includes(q) ||
        brandTxt.toLowerCase().includes(q) ||
        (r['备注'] ?? '').toLowerCase().includes(q)
      );
    });
    return sortTableRows(filtered);
  }, [draft.rows, countryFilter, industryFilter, searchQuery, sortTableRows]);

  /** 当前筛出范围的生效顺序预览：国家+产业优先，否则沿用产业默认，未配置品牌按首字母跟在后面 */
  const effectivePreview = useMemo(() => {
    const targetCc = countryFilter === '__all' || countryFilter === '__wildcard' ? '' : countryFilter;
    const rowsInInd = draft.rows.filter((r) => (r['产业'] ?? '').trim() === industryFilter && (r['品牌'] ?? '').trim() !== '');
    const ccRows = targetCc ? rowsInInd.filter((r) => (r['国家编码'] ?? '').trim() === targetCc) : [];
    const fallbackUsed = Boolean(targetCc && ccRows.length === 0);
    const activeRows = sortTableRows(ccRows.length ? ccRows : rowsInInd.filter((r) => (r['国家编码'] ?? '').trim() === ''));
    const configured = [...new Set(activeRows.map((r) => (r['品牌'] ?? '').trim()).filter(Boolean))];
    const configuredSet = new Set(configured);
    const trailingAlpha = brands.filter((b) => !configuredSet.has(b)).sort((a, b) => a.localeCompare(b, 'en'));
    return { targetCc, fallbackUsed, configured, trailingAlpha };
  }, [draft.rows, countryFilter, industryFilter, brands, sortTableRows]);

  const statusOf = (r: TableRow) => {
    const k = rowKeyOf(r);
    const res = draft.results.get(k);
    if (res?.status === 'error') return <Tooltip title={res.reasons.join('；')}><StatusTag tone="error">错误</StatusTag></Tooltip>;
    if (k.startsWith('__new_')) return <StatusTag tone="new">新增</StatusTag>;
    if (draft.dirtyKeys.has(k)) return <StatusTag tone="dirty">未保存</StatusTag>;
    return null;
  };

  const showStatusCol = draft.count > 0 || draft.results.size > 0;
  const orderButtonsEnabled = canEdit && !searchQuery.trim();

  return (
    <AdminProvider>
      <div className="lpl-admin-page" data-testid="brand-order-page">
        <AdminPageHeader
          title="对比品牌顺序"
          meta={`共 ${formatInt(shownRows.length)} / ${formatInt(draft.rows.length)} 条配置（${industryFilter}）`}
          extra={
            <Space size={space.xs} wrap>
              {canEdit && (
                <Button size="small" type="primary" icon={<PlusOutlined />} onClick={addRow} data-testid="brand-order-add-btn">
                  新增顺位
                </Button>
              )}
              <TableQuickIO table="对比品牌配置" canEdit={canEdit} unsavedCount={draft.count} onImported={onImported} />
            </Space>
          }
        />

        <AdminFilterBar>
          <Select
            size="small"
            popupMatchSelectWidth={false}
            aria-label="按国家筛选"
            value={countryFilter}
            onChange={setCountryFilter}
            style={{ width: 176 }}
            showSearch
            optionFilterProp="label"
            options={[
              { value: '__all', label: '全部国家（含产业默认）' },
              { value: '__wildcard', label: '仅产业默认（不带国家）' },
              ...countries,
            ]}
          />
          <Select
            size="small"
            popupMatchSelectWidth={false}
            aria-label="按产业筛选"
            value={industryFilter}
            onChange={setIndustryFilter}
            style={{ width: 96 }}
            options={INDUSTRY_OPTIONS}
          />
          <Input
            allowClear
            size="small"
            aria-label="搜索品牌顺序规则"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder="搜索国家 / 品牌 / 备注"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ width: 196 }}
          />
        </AdminFilterBar>

        <div className="lpl-admin-content-pad">
          {canEdit && <DirtyBar count={draft.count} saving={draft.saving} onSave={() => void onSave()} onDiscard={draft.discard} />}
          {draft.error && <Alert type="error" showIcon message={draft.error} style={{ marginBottom: space.md }} />}
          {loadError && <Alert type="error" showIcon message={`对比品牌配置读取失败：${loadError}`} style={{ marginBottom: space.md }} />}

          <div
            data-testid="brand-order-effective-preview"
            style={{
              marginBottom: space.md,
              padding: `${space.xs + 2}px ${space.md}px`,
              background: color.canvasSoft,
              border: `1px solid ${color.hairline}`,
              borderRadius: radius.control,
              fontSize: adminFont.note,
              color: color.body,
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: space.sm,
            }}
          >
            <span style={{ fontWeight: 600, color: color.ink }}>
              {effectivePreview.targetCc
                ? `${countryNameOf(effectivePreview.targetCc)} · ${industryFilter} 生效顺序${effectivePreview.fallbackUsed ? '（沿用产业默认）' : ''}`
                : `产业默认 · ${industryFilter} 生效顺序`}
              ：
            </span>
            <span>
              {effectivePreview.configured.length > 0
                ? effectivePreview.configured.map((b, i) => `${i + 1}. ${brandLabelOf(b)}`).join(' · ')
                : '暂未配置优先品牌'}
            </span>
            {effectivePreview.trailingAlpha.length > 0 && (
              <span style={{ color: color.mute }}>
                → 未配置按首字母：{effectivePreview.trailingAlpha.map((b) => brandLabelOf(b)).join(' · ')}
              </span>
            )}
          </div>

          <Table<TableRow>
            className="lpl-admin-table"
            size="small"
            tableLayout="fixed"
            loading={loading}
            rowKey={rowKeyOf}
            dataSource={shownRows}
            pagination={false}
            rowClassName={(r) => (draft.results.get(rowKeyOf(r))?.status === 'error' ? errorRowClass : draft.dirtyKeys.has(rowKeyOf(r)) ? dirtyRowClass : '')}
            locale={{ emptyText: '该范围尚无配置：所有竞品品牌按首字母顺序排列' }}
            columns={[
              {
                title: '国家',
                dataIndex: '国家编码',
                width: 158,
                render: (v: string, r) =>
                  canEdit ? (
                    <Select
                      size="small"
                      value={v ?? ''}
                      options={[{ value: '', label: '产业默认（不带国家）' }, ...countries]}
                      onChange={(cc) => draft.edit(rowKeyOf(r), { 国家编码: cc })}
                      style={{ width: 144 }}
                      aria-label="国家"
                      popupMatchSelectWidth={false}
                      showSearch
                      optionFilterProp="label"
                    />
                  ) : (
                    v ? countryNameOf(v) : '产业默认（不带国家）'
                  ),
              },
              {
                title: '产业',
                dataIndex: '产业',
                width: 96,
                render: (v: string, r) =>
                  canEdit ? (
                    <Select
                      size="small"
                      value={v || industryFilter}
                      options={INDUSTRY_OPTIONS}
                      onChange={(x) => draft.edit(rowKeyOf(r), { 产业: x })}
                      style={{ width: 82 }}
                      aria-label="产业"
                      popupMatchSelectWidth={false}
                    />
                  ) : (
                    v || '—'
                  ),
              },
              {
                title: '排序',
                dataIndex: '排序',
                width: 132,
                render: (v: string, r) => {
                  const grp = groupRowsFor(r);
                  const idx = grp.findIndex((x) => rowKeyOf(x) === rowKeyOf(r));
                  return (
                    <Space size={4} align="center">
                      {canEdit ? (
                        <Input
                          size="small"
                          className="tnum"
                          aria-label="排序"
                          value={v ?? ''}
                          onChange={(e) => draft.edit(rowKeyOf(r), { 排序: e.target.value })}
                          style={{ width: 48, textAlign: 'right' }}
                        />
                      ) : (
                        <span className="tnum" style={{ fontWeight: 600 }}>{v || '—'}</span>
                      )}
                      {orderButtonsEnabled && (
                        <>
                          <Button
                            size="small"
                            type="text"
                            icon={<ArrowUpOutlined />}
                            aria-label="上移"
                            disabled={idx <= 0}
                            onClick={() => moveRow(r, -1)}
                          />
                          <Button
                            size="small"
                            type="text"
                            icon={<ArrowDownOutlined />}
                            aria-label="下移"
                            disabled={idx < 0 || idx >= grp.length - 1}
                            onClick={() => moveRow(r, 1)}
                          />
                        </>
                      )}
                    </Space>
                  );
                },
              },
              {
                title: '品牌',
                dataIndex: '品牌',
                width: 184,
                render: (v: string, r) => {
                  const rk = rowKeyOf(r);
                  const sk = scopeKeyOf(r);
                  const usedByOthers = new Set(
                    draft.rows
                      .filter((x) => rowKeyOf(x) !== rk && scopeKeyOf(x) === sk)
                      .map((x) => (x['品牌'] ?? '').trim())
                      .filter(Boolean),
                  );
                  const opts = [...new Set([...brands, ...(v ? [v] : [])])]
                    .filter((b) => !usedByOthers.has(b) || b === v)
                    .map((b) => ({
                      value: b,
                      label: (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <BrandDot brand={b} />
                          <span>{brandLabelOf(b)}</span>
                        </span>
                      ),
                    }));
                  if (!canEdit) {
                    return v ? (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }} title={v}>
                        <BrandDot brand={v} />
                        <span>{brandLabelOf(v)}</span>
                      </span>
                    ) : (
                      '—'
                    );
                  }
                  return (
                    <Select
                      size="small"
                      showSearch
                      optionFilterProp="value"
                      aria-label="品牌"
                      placeholder="选择品牌"
                      value={v || undefined}
                      options={opts}
                      onChange={(b: string) => draft.edit(rk, { 品牌: b })}
                      style={{ width: 164 }}
                      popupMatchSelectWidth={false}
                    />
                  );
                },
              },
              {
                title: '备注',
                dataIndex: '备注',
                width: 180,
                ellipsis: true,
                render: (v: string, r) => (
                  <ReadOnlyEditCell
                    value={v ?? ''}
                    canEdit={canEdit}
                    ariaLabel="备注"
                    emptyText="—"
                    initialEditing={rowKeyOf(r).startsWith('__new_')}
                    onChange={(next) => draft.edit(rowKeyOf(r), { 备注: next })}
                  />
                ),
              },
              ...(showStatusCol ? [{ title: '状态', key: 'st', width: 76, render: (_: unknown, r: TableRow) => statusOf(r) }] : []),
              ...(canEdit
                ? [
                    {
                      title: '操作',
                      key: 'op',
                      width: 56,
                      render: (_: unknown, r: TableRow) => (
                        <Button
                          size="small"
                          type="text"
                          className="lpl-admin-quiet-danger lpl-row-hover-reveal"
                          icon={<CloseOutlined />}
                          aria-label="删除"
                          onClick={() => draft.remove(rowKeyOf(r))}
                        />
                      ),
                    },
                  ]
                : []),
            ]}
          />
        </div>
      </div>
    </AdminProvider>
  );
}
