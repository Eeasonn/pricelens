// ============================================================
// 配置对标弹窗（第四十四轮施工 / 第四十五轮入口下沉 / 预警中心重构定版为唯一入口）：
// 总览各本品牌 ROM 行的「＋ 添加竞品」直达（预选该 ROM）。原配置页竞品矩阵整块
// 删除后，本浮窗吸收其三个独有能力：①「恢复默认（auto）」（footer 左，Popconfirm）；
// ②候选区品牌筛选 + 搜索（原品牌分列视角）；③↑↓ 任意排序（首位 = 主竞品，
// 语义等价取代原「设为主竞品」按钮）。
// 业界范式（2026-10 调研）：「推荐 + 人工确认」的 human-in-the-loop（Competera/
// Pricefx）——候选区按同档位优先、价差升序排（v0 置信度 = 价差%），人工添加/移除/排序；
// 保存走 configStore.manual 快照 + CONFIG_CHANGED_EVENT 广播（矩阵与看板竞品即时同步）。
// 映射粒度 = ROM 级（own_model_id × own_romram → competitor_sku_id）。
// 第一百八十五轮（外部 UX 审计落地）：「恢复默认」收窄为只恢复当前正在编辑的这条
// 配置（clearBenchmarkEntry），不再清整份跨国快照；去掉 keyboard={false}，
// Esc 关闭 = 取消（草稿不保存），与其他弹窗一致。
// 第一百九十轮（外部 UX 审计落地）：产品名改两行截断（窄屏不再只剩一个字）、
// 「★ 主竞品」徽标禁逐字竖排、10px 信息文字升 11px；品牌筛选改原生 button
// （键盘可达 + aria-pressed）；↑↓/移除/添加/搜索补上下文可访问名称。
// ============================================================
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Input, Modal, Popconfirm, Segmented, Tooltip, message } from 'antd';
import { DownOutlined, SearchOutlined, UpOutlined } from '@ant-design/icons';
import BrandDot from '../../components/BrandMark';
import { useRole } from '../../access/role';
import { COMPETITOR_BRANDS } from '../../components/ProductCascader/tree';
import { TIER_LABELS } from '../../dataModel/aggregate';
import { getCurrentCountry } from '../../state/currentScope';
import { useFilters } from '../../state/FiltersContext';
import type { OverviewModel, OverviewRow, OverviewTierBand } from '../../dataModel/aggregate';
import type { DimBenchmark } from '../../dataModel/types';
import { BENCHMARK_CAP_PER_CONFIG, benchmarkGroupKey, clearBenchmarkEntry, getEffectiveBenchmark, manualBenchmarkKeysOf, notifyConfigChanged, saveBenchmarkGroup } from '../../state/configStore';
import { CONFIG_CHANGED_EVENT } from '../../state/lplKeys';
import { color, fontSize, formatPrice, radius, selectAccent, selectSoft, selectSoftInk } from '../../theme/tokens';

const norm = (r: string): string => r.replace(/\s+/g, '');

interface Candidate {
  model: OverviewModel;
  row: OverviewRow;
  /** 价差率（相对当前本品牌 ROM 现价）；任一侧无价 = null（沉底） */
  dist: number | null;
}

export interface BenchConfigModalProps {
  open: boolean;
  model: OverviewModel | null;
  bands: OverviewTierBand[];
  /** 第四十五轮：从总览某 ROM 行进入时预选该 ROM（缺省 = 首个 ROM） */
  initialRomram?: string | null;
  onClose: () => void;
}

/** 卸载式渲染（同 DrillModal/SnapshotModal 惯例）：关闭即整棵卸载（含草稿态），
 *  防 antd5 + StrictMode 下遮罩残留；父组件传参结构不变。钩子都在 Inner，
 *  外层先行 return 不会造成钩子数漂移。 */
export default function BenchConfigModal(props: BenchConfigModalProps) {
  if (!props.open) return null;
  return <BenchConfigModalInner {...props} />;
}

function BenchConfigModalInner({ open, model, bands, initialRomram, onClose }: BenchConfigModalProps) {
  // 2026-11-06 RBAC：弹窗被配置页与总览「＋添加竞品」共用——内部统一门控，
  // 查阅者只读（增删/排序/保存/恢复默认全禁用），入口按钮不重复判断角色
  const canEdit = useRole() === 'gtm';
  // 传入 bands 的价格按全局币种构造（BenchmarkConfigBlock 同 state.currency 取数），
  // 展示须同币种——硬编码 usd 会在本币态显示 '$' 前缀 + 本币数值（第一百二十五轮）
  const currency = useFilters().state.currency;
  const [romIdx, setRomIdx] = useState(0);
  const [draft, setDraft] = useState<DimBenchmark[]>([]);
  // 候选区筛选（预警中心重构新增：品牌 chips + 搜索，补齐原配置页品牌视角）
  const [brandSel, setBrandSel] = useState<string[]>([]);
  const [keyword, setKeyword] = useState('');

  // initialRomram → 行下标（找不到该 ROM 回退首个）；modal 关闭态下重算不生效
  const initialIdx = useMemo(() => {
    if (!model || !initialRomram) return 0;
    const k = model.rows.findIndex((r) => norm(r.romram) === norm(initialRomram));
    return k >= 0 ? k : 0;
  }, [model, initialRomram]);

  // 打开/换型号：重置为当前生效配置快照（manual 优先、回退 auto）+ 入口 ROM + 清筛选
  // 同时记下打开时的生效全表：保存 / 恢复默认时据此知道「弹窗里这一组」由哪些组键构成
  // （可能同时含通配行 = 国家码为空，与本国行；见 save / restoreAuto）
  const baselineRef = useRef<DimBenchmark[]>([]);
  useEffect(() => {
    if (open) {
      const effective = getEffectiveBenchmark();
      baselineRef.current = effective;
      setDraft(effective);
      setRomIdx(initialIdx);
      setBrandSel([]);
      setKeyword('');
    }
  }, [open, model?.modelId, initialIdx]);

  const rom = model ? model.rows[Math.min(romIdx, model.rows.length - 1)] : undefined;

  const cc = getCurrentCountry();
  const inGroup = (r: DimBenchmark): boolean =>
    !!model && !!rom && (r.country_code ?? cc) === cc && r.own_model_id === model.modelId && norm(r.own_romram) === norm(rom.romram);
  const currentRows = useMemo(() => draft.filter(inGroup), [draft, model, rom, cc]); // eslint-disable-line react-hooks/exhaustive-deps
  const sortedRows = useMemo(() => [...currentRows].sort((a, b) => a.sort - b.sort), [currentRows]);
  const mappedSkus = useMemo(() => new Set(currentRows.map((r) => r.competitor_sku_id)), [currentRows]);

  /** 候选 = 全部竞品型号 ROM 行；同档位优先、价差升序（无价沉底）+ 品牌/关键词筛选 */
  const { sameTier, otherGroups, brandOptions } = useMemo(() => {
    if (!model || !rom) return { sameTier: [] as Candidate[], otherGroups: [] as { tierCode: string; items: Candidate[] }[], brandOptions: [] as string[] };
    const kw = keyword.trim().toLowerCase();
    const pass = (c: { model: OverviewModel; row: OverviewRow }): boolean =>
      (brandSel.length === 0 || brandSel.includes(c.model.brand)) &&
      (kw === '' || `${c.row.modelName} ${c.row.romram}`.toLowerCase().includes(kw));
    const all: Candidate[] = bands
      .flatMap((b) => b.models)
      .filter((m) => !m.isOwn && m.modelId !== model.modelId)
      .flatMap((m) => m.rows.map((row) => ({ model: m, row })))
      .filter(pass)
      .map((c) => ({
        ...c,
        dist: c.row.price != null && rom.price != null ? Math.abs(c.row.price - rom.price) / rom.price : null,
      }))
      .sort((a, b) => (a.dist ?? Number.POSITIVE_INFINITY) - (b.dist ?? Number.POSITIVE_INFINITY));
    const same = all.filter((c) => c.model.tierCode === model.tierCode);
    const otherGroups = bands
      .filter((b) => b.tierCode !== model.tierCode)
      .map((b) => ({ tierCode: b.tierCode, items: all.filter((c) => c.model.tierCode === b.tierCode) }))
      .filter((g) => g.items.length > 0);
    const brandOptions = [...new Set(bands.flatMap((b) => b.models).filter((m) => !m.isOwn && m.modelId !== model.modelId).map((m) => m.brand))]
      .sort((a, b) => {
        const ia = COMPETITOR_BRANDS.indexOf(a);
        const ib = COMPETITOR_BRANDS.indexOf(b);
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
      });
    return { sameTier: same, otherGroups, brandOptions };
  }, [bands, model, rom, brandSel, keyword]);

  const writeGroup = (rows: DimBenchmark[]): void => {
    // 只重写本国×本型号×当前配置组，其余草稿行（含别国）原样保留
    setDraft([...draft.filter((r) => !inGroup(r)), ...rows]);
  };
  const addComp = (skuId: string): void => {
    if (!model || !rom) return;
    // 第一百一十五轮（评审拍板）：每个配置最多 BENCHMARK_CAP_PER_CONFIG 款竞品——编辑侧同步硬限
    if (currentRows.length >= BENCHMARK_CAP_PER_CONFIG) {
      message.warning(`每个配置最多 ${BENCHMARK_CAP_PER_CONFIG} 款竞品，请先移除后再添加`);
      return;
    }
    const nextSort = currentRows.length === 0 ? 1 : Math.max(...currentRows.map((r) => r.sort)) + 1;
    writeGroup([
      ...currentRows,
      { country_code: getCurrentCountry(), own_model_id: model.modelId, own_romram: rom.romram, competitor_sku_id: skuId, sort: nextSort, source: 'manual' },
    ]);
  };
  const removeComp = (skuId: string): void => {
    writeGroup(currentRows.filter((r) => r.competitor_sku_id !== skuId));
  };
  /** ↑↓ 排序（预警中心重构：取代原「设为主竞品」——首位 = 主竞品，sort 重排 1..n） */
  const moveComp = (skuId: string, delta: number): void => {
    const idx = sortedRows.findIndex((r) => r.competitor_sku_id === skuId);
    const to = idx + delta;
    if (idx < 0 || to < 0 || to >= sortedRows.length) return;
    const next = [...sortedRows];
    [next[idx], next[to]] = [next[to], next[idx]];
    writeGroup(next.map((r, i) => ({ ...r, sort: i + 1 })));
  };

  /** 弹窗里这一组（本国 × 本型号 × 当前配置，含通配行）在打开时由哪些组键构成；
   *  打开时该组一行都没有 → 只有本国键 */
  const groupBaselineKeys = (): string[] => {
    const own = { own_model_id: model?.modelId ?? '', own_romram: rom?.romram ?? '' };
    const keys = [...new Set(baselineRef.current.filter(inGroup).map((r) => benchmarkGroupKey(r)))];
    return keys.length ? keys : [benchmarkGroupKey({ country_code: getCurrentCountry(), ...own })];
  };

  const save = (): void => {
    // 2026-11-29 审计修复 P1-9：只落当前编辑的这一组（国家 × 型号 × 配置）。此前把整份草稿
    //（= 打开时的 getEffectiveBenchmark() 全表）写进人工快照——全部组都成了人工组，此后
    // 服务器下发的新矩阵在本机不再生效，界面却仍标「矩阵」（真机：只改一组 → 落盘 932 行）。
    // getEffectiveBenchmark 自 2026-11-11 起是「人工组按组遮蔽矩阵」语义，只存增量是正确的。
    // 空组（把该配置的竞品全删了）也要落：saveBenchmarkGroup 以「与矩阵一致」为撤销条件，
    // 全删 ≠ 矩阵默认，会保留为空的人工组——用户删掉的竞品不会在下一次读取时重新出现。
    // 独立评审 m9：这一组可能含通配行（矩阵里国家码留空 = 对所有国家生效）。各行按自己的
    // 组键落盘（通配行仍是通配，改它影响所有国家）——此前统一按本国键过滤，通配行的改动被
    // 丢掉、提示仍是「已保存」，该组只有通配行时还给本国写一条「人工清空」占位
    // 复审 R2（m9 的残留）：保存键 = 草稿里仍有行的键 ∪ 打开时该组的键。通配行与本国行并存时
    // 只删光其中一类，那一类的键在草稿里已经没有行——不并上打开时的键就不会落盘，矩阵行原样
    // 回来，删除静默丢失。删空的键走 saveBenchmarkGroup([], key)：矩阵有行 → 落「人工清空」
    // 占位（键是它自己的，不串到别的国家）；矩阵本就没有 → 与矩阵一致，不进快照
    if (model && rom) {
      const byKey = new Map<string, DimBenchmark[]>();
      for (const r of draft.filter(inGroup)) {
        const k = benchmarkGroupKey(r);
        byKey.set(k, [...(byKey.get(k) ?? []), r]);
      }
      const keys = [...new Set([...groupBaselineKeys(), ...byKey.keys()])];
      for (const key of keys) saveBenchmarkGroup(byKey.get(key) ?? [], key);
    }
    window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
    message.success('对标配置已保存，看板对比区已同步');
    onClose();
  };

  const restoreAuto = (): void => {
    // 第一百八十五轮（外部 UX 审计落地）：只恢复当前正在编辑的这条（国家×型号×配置）
    // 回系统默认，其他国家/型号/配置的人工对标原样保留（原实现清整份快照，不可撤销）；
    // 草稿按落盘后的生效矩阵重建——未保存的其他改动不随恢复落盘。
    // 独立评审 m9：组里含通配行时，通配键下的人工快照一并移除（否则通配行恢复不了默认）
    // 复审 R2 连带（真机坐实）：还要并上快照里属于「本型号 × 本配置」的键——被「人工清空」占位
    // 遮住的键在弹窗里一行都看不到，不在「打开时有行的键」里；不清它，恢复默认后那一类行仍被遮着
    if (model && rom) {
      const keys = [...new Set([...groupBaselineKeys(), ...manualBenchmarkKeysOf(model.modelId, rom.romram, getCurrentCountry())])];
      for (const key of keys) {
        const [keyCc, ...rest] = key.split('|');
        const keyMid = rest.shift() ?? '';
        clearBenchmarkEntry(keyCc, keyMid, rest.join('|'));
      }
    }
    setDraft(getEffectiveBenchmark());
    window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
    message.success('已恢复当前配置的默认对标，其他配置未受影响');
    onClose();
  };

  const candRow = (c: Candidate) => {
    const mapped = mappedSkus.has(c.row.skuId);
    return (
      <div
        key={c.row.skuId}
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0,1fr) 76px 64px auto',
          alignItems: 'center',
          gap: 8,
          padding: '5px 10px',
          borderRadius: radius.control,
          background: mapped ? '#f5f5f5' : undefined,
        }}
      >
        {/* 第一百九十轮：外壳允许换行，窄屏下容量段自然落到名称下一行，不再互相挤压 */}
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, flexWrap: 'wrap' }}>
          <BrandDot brand={c.row.brand} size={7} />
          {/* 产品名两行截断（原单行省略在窄屏只剩一个字）；title 兜底完整名称 */}
          <span
            title={c.row.modelName}
            style={{
              fontSize: 12, fontWeight: 600, color: color.ink,
              display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical',
              overflow: 'hidden', overflowWrap: 'anywhere',
            }}
          >
            {c.row.modelName}
          </span>
          <span style={{ fontSize: 11, color: color.mute, whiteSpace: 'nowrap' }}>{c.row.romram}</span>
        </span>
        <span className="tnum" style={{ fontSize: 12, fontWeight: 600, color: color.ink, textAlign: 'right' }}>
          {formatPrice(c.row.price, currency)}
        </span>
        <span className="tnum" style={{ fontSize: 11, color: c.dist != null && c.dist <= 0.15 ? '#0a7d38' : color.mute, textAlign: 'right' }}>
          {c.dist != null ? `价差 ${Math.round(c.dist * 100)}%` : '—'}
        </span>
        {mapped ? (
          <span style={{ fontSize: 10, color: color.mute, padding: '0 6px' }}>已配置</span>
        ) : (
          <Button
            size="small"
            style={{ height: 22, fontSize: 11 }}
            disabled={!canEdit}
            aria-label={`添加 ${c.row.modelName} ${c.row.romram} 为对标竞品`}
            onClick={() => addComp(c.row.skuId)}
          >
            添加
          </Button>
        )}
      </div>
    );
  };

  const sectionTitle = (t: string, note?: string) => (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, margin: '10px 0 4px' }}>
      <span style={{ fontSize: 12, fontWeight: 600, color: color.body }}>{t}</span>
      {note && <span style={{ fontSize: 11, color: color.mute }}>{note}</span>}
    </div>
  );

  return (
    <Modal
      open={open}
      onCancel={onClose}
      maskClosable={false}
      width={720}
      centered
      title={model ? `配置对标 · ${model.modelName}` : '配置对标'}
      footer={
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {/* 恢复默认（auto）——第一百八十五轮收窄：只恢复当前配置，不动其他国家/配置 */}
          <Popconfirm
            title="恢复默认对标？"
            description="仅恢复当前配置的对标，其他配置不受影响"
            okText="恢复"
            cancelText="取消"
            disabled={!canEdit}
            onConfirm={restoreAuto}
          >
            <Button size="small" disabled={!canEdit}>
              恢复默认
            </Button>
          </Popconfirm>
          {!canEdit && (
            <Tooltip title="查阅者不可修改配置，请联系 GTM">
              <span style={{ fontSize: fontSize.caption, color: color.mute }}>查阅者只读</span>
            </Tooltip>
          )}
          <span style={{ flex: 1 }} />
          <Button size="small" onClick={onClose}>
            取消
          </Button>
          <Button type="primary" size="small" disabled={!canEdit} onClick={save}>
            保存配置
          </Button>
        </div>
      }
    >
      {model && rom && (
        <div>
          {/* ROM 维度切换：映射按 own_romram 存储 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
            <span style={{ fontSize: 12, color: color.mute }}>配置</span>
            <Segmented
              size="small"
              value={Math.min(romIdx, model.rows.length - 1)}
              onChange={(v) => setRomIdx(v as number)}
              options={model.rows.map((r, i) => ({ label: r.romram, value: i }))}
            />
            <span className="tnum" style={{ fontSize: 12, fontWeight: 600, color: color.ink, marginLeft: 'auto' }}>
              {formatPrice(rom.price, currency)}
            </span>
          </div>

          {/* 已配置（当前 ROM）：首位 = 主竞品★，↑↓ 微调次序（预警中心重构收编原配置页排序能力） */}
          {sectionTitle(
            `已配置对标（${currentRows.length}/${BENCHMARK_CAP_PER_CONFIG}）`,
            '首位为主竞品 · ↑↓ 调整次序',
          )}
          {currentRows.length === 0 ? (
            <div style={{ border: `1px dashed ${color.hairlineStrong}`, borderRadius: radius.card, padding: '8px 12px', fontSize: 12, color: color.mute }}>
              该 ROM 暂无对标竞品 — 从下方候选添加
            </div>
          ) : (
            sortedRows.map((r, i) => {
              // sku_id 解析：型号段 + ROM 段 + 色段；型号/ROM 信息从 bands 找回，价格取该色现价
              const [mid, romSeg] = r.competitor_sku_id.split('__');
              const colorSeg = r.competitor_sku_id.split('__').slice(2).join('__');
              const cm = bands.flatMap((b) => b.models).find((m) => m.modelId === mid);
              const cRow = cm?.rows.find((row) => norm(row.romram) === norm(romSeg ?? ''));
              const colorPrice = cRow?.colors.find((c) => c.skuId === r.competitor_sku_id)?.price ?? null;
              return (
                <div
                  key={r.competitor_sku_id}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'minmax(0,1fr) 76px auto',
                    alignItems: 'center',
                    gap: 8,
                    padding: '5px 10px',
                    borderRadius: radius.control,
                    background: '#fafafa',
                    marginBottom: 4,
                  }}
                >
                  {/* 第一百九十轮：外壳允许换行——窄屏下 ROM·颜色段换到名称下一行，不再逐字竖排挤压 */}
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, flexWrap: 'wrap' }}>
                    {cm && <BrandDot brand={cm.brand} size={7} />}
                    {/* 产品名两行截断（原单行省略在窄屏只剩 iPho…）；title 兜底完整名称 */}
                    <span
                      title={cm?.modelName ?? r.competitor_sku_id}
                      style={{
                        fontSize: 12, fontWeight: 600, color: color.ink,
                        display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical',
                        overflow: 'hidden', overflowWrap: 'anywhere',
                      }}
                    >
                      {cm?.modelName ?? r.competitor_sku_id}
                    </span>
                    <span style={{ fontSize: 11, color: color.mute, whiteSpace: 'nowrap' }}>
                      {cRow ? `${cRow.romram} · ${colorSeg}` : colorSeg}
                    </span>
                    {/* 徽标禁收缩禁断行：根治「★ 主竞品」被挤成逐字竖排 */}
                    {i === 0 && (
                      <span style={{ fontSize: 10, color: color.link, background: '#e8f1ff', borderRadius: radius.pill, padding: '0 6px', whiteSpace: 'nowrap', flexShrink: 0 }}>
                        ★ 主竞品
                      </span>
                    )}
                  </span>
                  <span className="tnum" style={{ fontSize: 12, fontWeight: 600, color: color.ink, textAlign: 'right' }}>
                    {formatPrice(colorPrice, currency)}
                  </span>
                  <span style={{ display: 'inline-flex', gap: 2, alignItems: 'center' }}>
                    <Button
                      type="text"
                      size="small"
                      disabled={i === 0 || !canEdit}
                      icon={<UpOutlined style={{ fontSize: 10 }} />}
                      style={{ height: 22, width: 22, padding: 0 }}
                      title="上移（移到首位 = 设为主竞品）"
                      aria-label={`上移 ${cm?.modelName ?? r.competitor_sku_id}`}
                      onClick={() => moveComp(r.competitor_sku_id, -1)}
                    />
                    <Button
                      type="text"
                      size="small"
                      disabled={i === sortedRows.length - 1 || !canEdit}
                      icon={<DownOutlined style={{ fontSize: 10 }} />}
                      style={{ height: 22, width: 22, padding: 0 }}
                      title="下移"
                      aria-label={`下移 ${cm?.modelName ?? r.competitor_sku_id}`}
                      onClick={() => moveComp(r.competitor_sku_id, 1)}
                    />
                    <Button
                      size="small"
                      style={{ height: 22, fontSize: 11 }}
                      disabled={!canEdit}
                      aria-label={`移除 ${cm?.modelName ?? r.competitor_sku_id} 的对标`}
                      onClick={() => removeComp(r.competitor_sku_id)}
                    >
                      移除
                    </Button>
                  </span>
                </div>
              );
            })
          )}

          {/* 候选区：品牌 chips + 搜索（原配置页品牌视角收编）+ 同档位推荐优先（价差升序） */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '10px 0 2px', flexWrap: 'wrap' }}>
            <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
              {brandOptions.map((b) => {
                const active = brandSel.includes(b);
                // 第一百九十轮：span role="button" 改原生 button——键盘可达 + aria-pressed 播报选中态（样式原样保留）
                return (
                  <button
                    key={b}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setBrandSel((prev) => (active ? prev.filter((x) => x !== b) : [...prev, b]))}
                    style={{
                      padding: '1px 8px',
                      fontSize: 10,
                      fontWeight: 600,
                      lineHeight: '17px',
                      borderRadius: radius.pill,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      color: active ? selectSoftInk : color.body,
                      background: active ? selectSoft : color.canvasSoft2,
                      border: `1px solid ${active ? selectAccent : color.hairline}`,
                    }}
                  >
                    {b}
                  </button>
                );
              })}
            </span>
            <Input
              size="small"
              allowClear
              aria-label="搜索型号或容量"
              prefix={<SearchOutlined style={{ fontSize: 11, color: color.mute }} />}
              placeholder="搜索型号 / 容量"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              style={{ width: 180, marginLeft: 'auto', fontSize: fontSize.caption }}
            />
          </div>
          <div style={{ maxHeight: '40vh', overflowY: 'auto', marginTop: 4 }}>
            {sameTier.length > 0 && (
              <>
                {sectionTitle(`同档位推荐 · ${TIER_LABELS[model.tierCode]}`, '按价差从近到远排序')}
                {sameTier.map(candRow)}
              </>
            )}
            {otherGroups.map((g) => (
              <div key={g.tierCode}>
                {sectionTitle(TIER_LABELS[g.tierCode as keyof typeof TIER_LABELS] ?? g.tierCode)}
                {g.items.map(candRow)}
              </div>
            ))}
            {sameTier.length === 0 && otherGroups.length === 0 && (
              <div style={{ padding: '16px 0', textAlign: 'center', fontSize: 12, color: color.mute }}>
                无匹配候选 — 调整品牌 / 关键词
              </div>
            )}
          </div>

          <div style={{ fontSize: fontSize.caption, color: color.mute, marginTop: 8, lineHeight: '16px' }}>
            保存后对标配置立即生效，可随时恢复默认；匹配竞品开启时看板对比区同步更新。
          </div>
        </div>
      )}
    </Modal>
  );
}
