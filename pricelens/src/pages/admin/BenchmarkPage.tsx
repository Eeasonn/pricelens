// ============================================================
// 数据管理台 · 竞品对标（B2）：对标表可编辑。按「国家 × 主品（品牌 / 型号 / 配置）」分组，
// 组内按对标次序；主品 / 竞品用 品牌 → 型号 → 配置 级联（选项限该国有价格的组合）；
// 上移 / 下移改次序、新增 / 删除；保存 = 批量提交 → 重取数据包，图表立即反映。
// 决策见 .impeccable/surfaces/admin-benchmark-promo.md。
// ============================================================
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, Cascader, Select, Space, Table, Tooltip } from 'antd';
import { ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { dimRegion } from '../../data';
import { fetchAllRows, type TableRow } from '../../data/adminApi';
import { color, fontSize, space } from '../../theme/tokens';
import { AdminCard, DirtyBar, StatusTag, dirtyRowClass, errorRowClass, numStyle } from './adminUi';
import { cfgLabel, decodeCfg, encodeCfg, productOptionsFor } from './productOptions';
import { rowKeyOf, useDraftRows } from './useDraftRows';

const MAIN = ['主品牌', '主型号', '主配置1', '主配置2'] as const;
const COMP = ['竞品品牌', '竞品型号', '竞品配置1', '竞品配置2'] as const;

const groupKeyOf = (r: TableRow): string => [r['国家'], ...MAIN.map((c) => r[c] ?? ''), r['主配置3'] ?? '', r['主配置4'] ?? ''].join('\u001f');

function countryOrder(): Map<string, number> {
  return new Map([...dimRegion].sort((a, b) => a.sort - b.sort).map((r, i) => [r.country_code, i]));
}

/** 展示顺序：国家（默认平台表序）→ 主品牌 → 主型号 → 主配置 → 对标次序 */
export function sortBenchmarkRows(rows: TableRow[]): TableRow[] {
  const co = countryOrder();
  const firstSeen = new Map<string, number>();
  rows.forEach((r, i) => {
    const g = groupKeyOf(r);
    if (!firstSeen.has(g)) firstSeen.set(g, i);
  });
  return [...rows].sort((a, b) => {
    const ga = groupKeyOf(a);
    const gb = groupKeyOf(b);
    if (ga !== gb) {
      const c = (co.get(a['国家']) ?? 1e9) - (co.get(b['国家']) ?? 1e9);
      if (c) return c;
      return (firstSeen.get(ga) ?? 0) - (firstSeen.get(gb) ?? 0);
    }
    return (Number(a['对标次序']) || 0) - (Number(b['对标次序']) || 0);
  });
}

const sideValue = (r: TableRow, cols: readonly string[]): string[] =>
  r[cols[0]] ? [r[cols[0]], r[cols[1]] ?? '', encodeCfg(r[cols[2]] ?? '', r[cols[3]] ?? '')] : [];

const sideText = (r: TableRow, cols: readonly string[]): string => {
  if (!r[cols[0]]) return '—';
  const cfg = cfgLabel(r[cols[2]] ?? '', r[cols[3]] ?? '');
  return `${r[cols[0]]} · ${r[cols[1]]}${cfg === '（无配置）' ? '' : ` · ${cfg}`}`;
};

export default function BenchmarkPage({ canEdit }: { canEdit: boolean }) {
  const { message } = App.useApp();
  const [country, setCountry] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const draft = useDraftRows('对标表');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const r = await fetchAllRows('对标表');
      draft.setBase(sortBenchmarkRows(r.rows));
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const shown = useMemo(() => (country ? draft.rows.filter((r) => r['国家'] === country) : draft.rows), [draft.rows, country]);
  // 组首行 rowSpan
  const spans = useMemo(() => {
    const m = new Map<string, number>();
    for (let i = 0; i < shown.length; i++) {
      const g = groupKeyOf(shown[i]);
      if (i > 0 && groupKeyOf(shown[i - 1]) === g) {
        m.set(rowKeyOf(shown[i]), 0);
        continue;
      }
      let n = 1;
      while (i + n < shown.length && groupKeyOf(shown[i + n]) === g) n++;
      m.set(rowKeyOf(shown[i]), n);
    }
    return m;
  }, [shown]);

  const groupRows = (r: TableRow): TableRow[] => draft.rows.filter((x) => groupKeyOf(x) === groupKeyOf(r));

  /** 组内上移 / 下移：整组按新顺序重编 1..n，次序变了的行标未保存 */
  const move = (r: TableRow, dir: -1 | 1): void => {
    const g = groupRows(r);
    const i = g.findIndex((x) => rowKeyOf(x) === rowKeyOf(r));
    const j = i + dir;
    if (j < 0 || j >= g.length) return;
    const order = [...g];
    [order[i], order[j]] = [order[j], order[i]];
    const renumbered = new Map(order.map((x, k) => [rowKeyOf(x), String(k + 1)]));
    const changed = order.filter((x) => x['对标次序'] !== renumbered.get(rowKeyOf(x))).map(rowKeyOf);
    const next = draft.rows.map((x) => (renumbered.has(rowKeyOf(x)) ? { ...x, 对标次序: renumbered.get(rowKeyOf(x))! } : x));
    draft.reorder(sortBenchmarkRows(next), changed);
  };

  /** 改主品 = 整组改（组内所有竞品行跟着换主品） */
  const setMain = (r: TableRow, v: string[] | undefined): void => {
    const [brand = '', model = '', cfg = ''] = v ?? [];
    const [c1, c2] = decodeCfg(cfg);
    for (const x of groupRows(r)) draft.edit(rowKeyOf(x), { 主品牌: brand, 主型号: model, 主配置1: c1, 主配置2: c2 });
  };
  const setComp = (r: TableRow, v: string[] | undefined): void => {
    const [brand = '', model = '', cfg = ''] = v ?? [];
    const [c1, c2] = decodeCfg(cfg);
    draft.edit(rowKeyOf(r), { 竞品品牌: brand, 竞品型号: model, 竞品配置1: c1, 竞品配置2: c2 });
  };
  const setCountryOf = (r: TableRow, cc: string): void => {
    for (const x of groupRows(r)) draft.edit(rowKeyOf(x), { 国家: cc });
  };

  const addCompetitor = (r: TableRow): void => {
    const g = groupRows(r);
    const maxOrder = Math.max(0, ...g.map((x) => Number(x['对标次序']) || 0));
    const blank: TableRow = { ...r, 对标次序: String(maxOrder + 1), 竞品品牌: '', 竞品型号: '', 竞品配置1: '', 竞品配置2: '', 竞品配置3: '', 竞品配置4: '' };
    draft.add(blank, rowKeyOf(g[g.length - 1]));
  };
  const addGroup = (): void => {
    const cc = country || dimRegion.find((x) => x.enabled)?.country_code || '';
    const blank: TableRow = { 国家: cc, 主品牌: '', 主型号: '', 主配置1: '', 主配置2: '', 主配置3: '', 主配置4: '', 对标次序: '1', 竞品品牌: '', 竞品型号: '', 竞品配置1: '', 竞品配置2: '', 竞品配置3: '', 竞品配置4: '' };
    draft.add(blank);
  };

  const onSave = async (): Promise<void> => {
    const r = await draft.save(`管理台-对标表（${draft.count} 处）`);
    if (r.ok) {
      message.success(`已保存，备份编号 ${r.backupId ?? '—'}；图表已按新对标刷新`);
      await load();
    }
  };

  const countries = useMemo(
    () => [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort).map((r) => ({ value: r.country_code, label: `${r.country_code} · ${r.country_name}` })),
    [],
  );

  const statusOf = (r: TableRow) => {
    const k = rowKeyOf(r);
    const res = draft.results.get(k);
    if (res?.status === 'error') return <Tooltip title={res.reasons.join('；')}><StatusTag tone="error">错误</StatusTag></Tooltip>;
    if (k.startsWith('__new_')) return <StatusTag tone="new">新增</StatusTag>;
    if (draft.dirtyKeys.has(k)) return <StatusTag tone="dirty">未保存</StatusTag>;
    return null;
  };

  return (
    <AdminCard
      title="竞品对标"
      extra={
        <Space size={space.sm}>
          <Select
            value={country}
            onChange={setCountry}
            style={{ width: 180 }}
            aria-label="国家筛选"
            options={[{ value: '', label: '全部国家' }, ...countries]}
            showSearch
            optionFilterProp="label"
          />
          {canEdit && (
            <Button icon={<PlusOutlined />} onClick={addGroup}>
              新增主品组
            </Button>
          )}
        </Space>
      }
    >
      {canEdit && <DirtyBar count={draft.count} saving={draft.saving} onSave={() => void onSave()} onDiscard={draft.discard} />}
      {draft.error && <Alert type="error" showIcon message={draft.error} style={{ marginBottom: space.md }} />}
      {loadError && <Alert type="error" showIcon message={`对标表读取失败：${loadError}`} style={{ marginBottom: space.md }} />}
      <Table<TableRow>
        className="lpl-admin-table"
        size="small"
        loading={loading}
        rowKey={rowKeyOf}
        dataSource={shown}
        pagination={{ defaultPageSize: 100, showSizeChanger: false, showTotal: (t) => <span className="tnum">共 {t} 行</span> }}
        rowClassName={(r) => {
          const k = rowKeyOf(r);
          if (draft.results.get(k)?.status === 'error') return errorRowClass;
          return draft.dirtyKeys.has(k) ? dirtyRowClass : '';
        }}
        locale={{ emptyText: country ? '该国没有对标配置' : '对标表为空' }}
        columns={[
          {
            title: '国家',
            dataIndex: '国家',
            width: 110,
            onCell: (r) => ({ rowSpan: spans.get(rowKeyOf(r)) ?? 1 }),
            render: (v: string, r) =>
              canEdit ? (
                <Select size="small" value={v} options={countries} onChange={(cc) => setCountryOf(r, cc)} style={{ width: 96 }} aria-label="国家" popupMatchSelectWidth={200} labelRender={(o) => String(o.value)} showSearch optionFilterProp="label" />
              ) : (
                v
              ),
          },
          {
            title: '主品',
            key: 'main',
            width: 300,
            onCell: (r) => ({ rowSpan: spans.get(rowKeyOf(r)) ?? 1, style: { verticalAlign: 'top' } }),
            render: (_: unknown, r) =>
              canEdit ? (
                <Cascader
                  size="small"
                  style={{ width: '100%' }}
                  options={productOptionsFor(r['国家'])}
                  value={sideValue(r, MAIN)}
                  onChange={(v) => setMain(r, v as string[] | undefined)}
                  showSearch
                  placeholder="品牌 / 型号 / 配置"
                  aria-label="主品"
                  allowClear={false}
                />
              ) : (
                <span style={{ fontWeight: 500 }}>{sideText(r, MAIN)}</span>
              ),
          },
          {
            title: '次序',
            dataIndex: '对标次序',
            width: 56,
            align: 'right',
            render: (v: string) => <span className="tnum" style={numStyle}>{v}</span>,
          },
          {
            title: '竞品',
            key: 'comp',
            render: (_: unknown, r) =>
              canEdit ? (
                <Cascader
                  size="small"
                  style={{ width: '100%', maxWidth: 360 }}
                  options={productOptionsFor(r['国家'])}
                  value={sideValue(r, COMP)}
                  onChange={(v) => setComp(r, v as string[] | undefined)}
                  showSearch
                  placeholder="品牌 / 型号 / 配置"
                  aria-label="竞品"
                  allowClear={false}
                />
              ) : (
                sideText(r, COMP)
              ),
          },
          { title: '状态', key: 'st', width: 76, render: (_: unknown, r) => statusOf(r) },
          ...(canEdit
            ? [
                {
                  title: '操作',
                  key: 'op',
                  width: 168,
                  render: (_: unknown, r: TableRow) => {
                    const g = groupRows(r);
                    const i = g.findIndex((x) => rowKeyOf(x) === rowKeyOf(r));
                    return (
                      <Space size={2}>
                        <Button size="small" type="text" icon={<ArrowUpOutlined />} aria-label="上移" disabled={i <= 0} onClick={() => move(r, -1)} />
                        <Button size="small" type="text" icon={<ArrowDownOutlined />} aria-label="下移" disabled={i >= g.length - 1} onClick={() => move(r, 1)} />
                        <Button size="small" type="text" icon={<PlusOutlined />} aria-label="新增竞品" onClick={() => addCompetitor(r)} />
                        <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label="删除" onClick={() => draft.remove(rowKeyOf(r))} />
                      </Space>
                    );
                  },
                },
              ]
            : []),
        ]}
      />
      <p style={{ margin: `${space.sm}px 0 0`, fontSize: fontSize.caption, color: color.mute }}>
        价格走势「按产品」的竞品来自这张表：每个主品取次序最靠前的 3 款。改主品会整组一起改。
      </p>
    </AdminCard>
  );
}
