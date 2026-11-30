// ============================================================
// 配置页「竞品对标配置」区块（2026-10-20 评审后补回：总览页置灰后对标维护入口丢失）。
// 当前国家（页头）× 产业（本块切换）下，列出全部我司型号 × 配置 → 对标竞品。
// 2026-11-10 Eason（matrix-only 临时口径）：四层逻辑取消、编辑按钮停用。
// 2026-11-11 Eason：编辑恢复（不再置灰）——矩阵为基底，人工编辑按「国家×型号×配置」
// 组覆盖生效（configStore.getEffectiveBenchmark），历史人工快照原样回归按组生效。
// 竞品 chip 显示 型号 · 配置（塌缩后仍在外面的配置层级）；收进「版本」次级
// 菜单的变体（表盘/联网方式/颜色）不在本表体现（2026-11-10 Eason 二轮）。
// 第一百九十轮（外部 UX 审计落地）：竞品行挂 .lpl-bm-row、配置名列挂 .lpl-bm-cfg
// （窄屏自动换行重排，修复 390px 下竞品 chips 被裁切、「编辑」覆盖内容）；
// 「编辑」补 aria-label（图标按钮无可见文字，读屏需要上下文名称）。
// 2026-11-10 UI 审计落地：行尾「矩阵」徽章 tooltip 与禁用「编辑」title 统一为
// MATRIX_READONLY_HINT（此前徽章孤词无解释、两处口径不一致）；禁用标签色
// 加深到 color.mute 并钉死 not-allowed 光标；分组标题条底色退役无出处的
// #f3f8ff，改取 color.canvasSoft2（中性分组内衬）。
// ============================================================
import { useEffect, useMemo, useState } from 'react';
import { Button, Empty, Popconfirm, Popover, Segmented, Tooltip } from 'antd';
import { EditOutlined, InfoCircleOutlined } from '@ant-design/icons';
import BrandDot from '../../components/BrandMark';
import { dimProduct, productRowBySku } from '../../data';
import { buildOverviewMatrix, TIER_LABELS } from '../../dataModel/aggregate';
import { INDUSTRY_LABELS, industriesOfCountry } from '../../dataModel/scope';
import type { DimBenchmark, Industry } from '../../dataModel/types';
import { BENCHMARK_CAP_PER_CONFIG, getEffectiveBenchmark, manualBenchmarkSummary, saveBenchmark, summarizeManualBenchmark } from '../../state/configStore';
import { useFilters } from '../../state/FiltersContext';
import { CONFIG_CHANGED_EVENT, LPL } from '../../state/lplKeys';
import { color, fontSize, radius, space, selectSoft, selectSoftInk } from '../../theme/tokens';
import { tierLabelShort } from '../../chart/PriceTrend/helpers';
import { configTextOf } from '../../components/ProductCascader/tree';
import BenchConfigModal from '../overview/BenchConfigModal';
import type { OverviewModel } from '../../dataModel/aggregate';

const norm = (s: string): string => s.replace(/\s+/g, '');

/** 行尾「矩阵」徽章 tooltip 与「编辑」按钮 title 同源说明句（2026-11-11 起
 *  人工编辑恢复：矩阵为基底、人工编辑过的组以人工为准） */
export const MATRIX_READONLY_HINT = '竞品关系来源：对标矩阵；人工编辑过的组以人工为准';

/** matrix-only：维表只发 source=matrix 行，本页所有对标统一挂矩阵标签；
 *  色/底取文档化 token（selectSoftInk/selectSoft 同值），不再存硬编码副本 */
const MATRIX_TAG = { text: '矩阵', fg: selectSoftInk, bg: selectSoft, hint: MATRIX_READONLY_HINT };

/** 「人工」徽章（独立评审 m10，审计 P1-9 的第三点）：人工快照里的行——该组由人钉住、不再
 *  跟随矩阵更新。此前每个 chip 旁边只有静态「矩阵」标签，人工快照只存改过的组之后，横幅条数
 *  是对的，界面上却看不出哪些组是人工的。色/底取文档化 token（color.warningInk /
 *  color.warningSoft，offer / 预警一系的琥珀语义） */
export const MANUAL_TAG_HINT = '竞品关系来源：人工编辑；该组不再跟随矩阵更新，编辑弹窗里「恢复默认」后重新跟随';
const MANUAL_TAG = { text: '人工', fg: color.warningInk, bg: color.warningSoft, hint: MANUAL_TAG_HINT };

/** 竞品显示名 = 型号 · 配置（仍在配置层级的产业）；收进「版本」次级菜单的
 *  变体（表盘/联网方式/颜色）不在本表体现（2026-11-10 Eason）。 */
function competitorLabel(p: { model_name: string; romram: string }): string {
  const cfg = configTextOf(p.romram);
  return cfg ? `${p.model_name} · ${cfg}` : p.model_name;
}

/** 读取当前人工对标快照（供清除前暂存；坏数据 / 无快照 → null） */
function readJsonSafe(): DimBenchmark[] | null {
  try {
    const raw = localStorage.getItem(LPL.cfgBenchmark);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? (parsed as DimBenchmark[]) : null;
  } catch {
    return null;
  }
}

export default function BenchmarkConfigBlock({ canEdit = true }: { canEdit?: boolean }) {
  const { state } = useFilters();
  const cc = state.countryCode;
  const industries = useMemo(() => industriesOfCountry(cc), [cc]);
  const [industry, setIndustry] = useState<Industry>(state.industry);
  useEffect(() => {
    if (!industries.includes(industry)) setIndustry(industries[0] ?? 'phone');
  }, [industries, industry]);

  // matrix-only：人工快照已停用（getEffectiveBenchmark 不再读它）。浏览器里若还留着
  // 历史快照，挂横幅说明「已停用」并给清除入口——避免误以为旧的人工配置仍在生效。
  const [manual, setManual] = useState(() => manualBenchmarkSummary());

  // 保存后（CONFIG_CHANGED_EVENT）重读生效对标
  const [tick, setTick] = useState(0);
  useEffect(() => {
    // R1 连带：人工快照规模随同刷新——对标弹窗 / 「＋添加竞品」保存后写出人工快照并广播，
    // 横幅与清除入口要即时出现（此前只在挂载 / 清除 / 撤销时刷新，要刷新页面才出来）
    const h = () => {
      setTick((t) => t + 1);
      setManual(manualBenchmarkSummary());
    };
    window.addEventListener(CONFIG_CHANGED_EVENT, h);
    return () => window.removeEventListener(CONFIG_CHANGED_EVENT, h);
  }, []);
  const bench = useMemo(() => getEffectiveBenchmark(), [tick]); // eslint-disable-line react-hooks/exhaustive-deps

  // 横幅 / 清除入口按「人工快照非空」判断（复审 R1）：快照里只剩「人工清空」占位行时条数为 0，
  // 但那些配置仍在遮蔽矩阵——入口不能跟着消失。条数只数竞品行，另报已人工清空的配置数。
  const manualCount = manual.rows;
  const clearedCount = manual.clearedGroups;
  const hasManual = manual.groups > 0;
  const manualScope = clearedCount > 0
    ? (manualCount > 0 ? `${manualCount} 条，${clearedCount} 个配置已人工清空` : `${clearedCount} 个配置已人工清空`)
    : `${manualCount} 条`;
  const manualConfirmText = clearedCount > 0
    ? (manualCount > 0
        ? `将删除这 ${manualCount} 条人工维护的对标、解除 ${clearedCount} 个配置的人工清空，全部恢复为跟随矩阵；清除后可在此撤销。`
        : `将解除这 ${clearedCount} 个配置的人工清空，全部恢复为跟随矩阵；清除后可在此撤销。`)
    : `将删除这 ${manualCount} 条人工维护的对标，全部恢复为跟随矩阵；清除后可在此撤销。`;
  const manualUndo = (s: { rows: number; clearedGroups: number }): string =>
    s.clearedGroups > 0
      ? (s.rows > 0 ? `已清除 ${s.rows} 条人工对标并解除 ${s.clearedGroups} 个配置的人工清空，全部恢复为跟随矩阵。` : `已解除 ${s.clearedGroups} 个配置的人工清空，全部恢复为跟随矩阵。`)
      : `已清除 ${s.rows} 条人工对标，全部恢复为跟随矩阵。`;
  // 2026-11-11 Eason：编辑按钮恢复（不再置灰）——点开对标配置弹窗（矩阵为基底，
  // 人工编辑按「国家×型号×配置」组覆盖生效）
  const [editing, setEditing] = useState<{ model: OverviewModel; romram: string } | null>(null);
  // 2026-11-29 审计修复 P2-9：清除是整表人工对标的破坏性操作——① 查阅者态按钮禁用（此前点击时
  // saveBenchmark(null) 被角色守卫拦成 no-op，但 setManualCount(0) 照样让横幅消失：查阅者看到
  // 「已清除」，实际人工对标仍在生效，刷新后横幅重现）；② GTM 清除前二次确认；③ 清除后暂存
  // 旧快照，提供撤销（误点一次不再丢掉全部人工对标）。
  const [undoSnapshot, setUndoSnapshot] = useState<DimBenchmark[] | null>(null);
  const clearManual = (): void => {
    const previous = readJsonSafe();
    saveBenchmark(null);
    setUndoSnapshot(previous);
    setManual(manualBenchmarkSummary());
    window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
    // tick 依赖只挂 CONFIG_CHANGED_EVENT，手动 set 保证本块立即回落维表默认
    setTick((t) => t + 1);
  };
  const undoClearManual = (): void => {
    if (!canEdit || !undoSnapshot) return;
    saveBenchmark(undoSnapshot);
    setUndoSnapshot(null);
    setManual(manualBenchmarkSummary());
    window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
    setTick((t) => t + 1);
  };
  const bands = useMemo(
    () => buildOverviewMatrix(state.currency, bench, null, { countryCode: cc, industry }),
    [bench, state.currency, cc, industry],
  );
  const ownModels = useMemo(() => bands.flatMap((b) => b.models).filter((m) => m.isOwn), [bands]);

  const compsOf = (modelId: string, romram: string): DimBenchmark[] =>
    bench
      .filter((b) => (b.country_code ?? cc) === cc && b.own_model_id === modelId && norm(b.own_romram) === norm(romram))
      .sort((a, b) => a.sort - b.sort);

  const totalPairs = ownModels.reduce((n, m) => n + m.rows.reduce((k, r) => k + compsOf(m.modelId, r.romram).length, 0), 0);

  // 第一百一十五轮（评审）：把匹配逻辑讲清在界面上——数据从哪来、优先级、上限。
  // 业务语义表述，不含工程细节（UI 禁解释性工程文案铁律）。2026-11-10 起 matrix-only。
  // 2026-11-25 Eason 重述：每个我司配置对每款竞品只取一个版本，按下述顺序就近取。
  const matchLogic = (
    <div style={{ maxWidth: 380, fontSize: 12, lineHeight: '20px', color: color.body }}>
      <div style={{ fontWeight: 600, color: color.ink, marginBottom: 4 }}>竞品怎么匹配</div>
      <div>① 以《产品竞品矩阵》为准：每个国家、每款产品按矩阵列出的竞品直配，列序即优先级。</div>
      <div>② 配置对配置，每个我司配置对每款竞品只取一个版本，竞品的同一版本可对应我司多个配置：存储和内存都一致就直接对应；否则先看存储一致的版本里内存最接近的，再看内存一致的版本里存储最接近的，都没有就取存储最接近的。高低两头一样接近时取低的那个。</div>
      <div>③ 矩阵里没给的国家和产品、以及矩阵指名但该国没有在售数据的竞品，一律留空——不自动补齐、不用近似款。</div>
      <div>④ 每行「编辑」可人工调整该配置的竞品：编辑过的组以人工为准，其余仍随矩阵更新。</div>
      <div style={{ marginTop: 4, fontWeight: 600, color: color.ink }}>每款产品每个配置最多 {BENCHMARK_CAP_PER_CONFIG} 个竞品；超出时按矩阵列序保留前 {BENCHMARK_CAP_PER_CONFIG} 个。</div>
    </div>
  );

  return (
    <>
      {hasManual ? (
      <div
        role="status"
        style={{
          display: 'flex', alignItems: 'center', gap: space.sm, marginBottom: space.sm,
          padding: `${space.sm}px ${space.sm}px`, background: '#fff7e6',
          border: `1px solid #ffd591`, borderRadius: radius.control,
          fontSize: fontSize.caption, color: '#874d00',
        }}
      >
        <span style={{ flex: 1, minWidth: 0 }}>
          检测到<b>人工维护对标</b>（{manualScope}）：{manualCount > 0
            ? '按「国家 × 产品 × 配置」组生效，覆盖同组矩阵；其余产品仍随矩阵更新。'
            : '被清空的配置不再带出矩阵竞品；其余产品仍随矩阵更新。'}
        </span>
        <Popconfirm
          title="清除全部人工对标？"
          description={manualConfirmText}
          okText="确认清除"
          cancelText="取消"
          disabled={!canEdit}
          onConfirm={clearManual}
        >
          <Button size="small" disabled={!canEdit} danger>{manualCount > 0 ? `清除人工对标（${manualCount} 条）` : `清除人工对标（${clearedCount} 个配置）`}</Button>
        </Popconfirm>
      </div>
    ) : null}
    {!hasManual && undoSnapshot && canEdit ? (
      <div
        role="status"
        style={{
          display: 'flex', alignItems: 'center', gap: space.sm, marginBottom: space.sm,
          padding: `${space.sm}px ${space.sm}px`, background: selectSoft,
          border: `1px solid ${color.hairline}`, borderRadius: radius.control,
          fontSize: fontSize.caption, color: selectSoftInk,
        }}
      >
        <span style={{ flex: 1, minWidth: 0 }}>{manualUndo(summarizeManualBenchmark(undoSnapshot))}</span>
        <Button size="small" onClick={undoClearManual} aria-label="撤销清除人工对标">撤销清除</Button>
      </div>
    ) : null}
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: space.md, flexWrap: 'wrap', marginBottom: space.base }}>
        <Segmented
          size="small"
          value={industry}
          onChange={(v) => setIndustry(v as Industry)}
          options={industries.map((i) => ({ label: INDUSTRY_LABELS[i], value: i }))}
        />
        <span className="tnum" style={{ fontSize: fontSize.caption, color: color.mute }}>
          {ownModels.length} 个型号 · {totalPairs} 条对标 · 每配置最多 {BENCHMARK_CAP_PER_CONFIG} 款
        </span>
        <Popover trigger="click" placement="bottomLeft" content={matchLogic} arrow={false}>
          <Button size="small" icon={<InfoCircleOutlined />} style={{ height: 24 }}>
            匹配逻辑
          </Button>
        </Popover>
        <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 6, alignItems: 'center' }}>
          <Tooltip title={MATRIX_TAG.hint}>
            <span style={{ fontSize: 10, fontWeight: 600, color: MATRIX_TAG.fg, background: MATRIX_TAG.bg, borderRadius: radius.pill, padding: '0 7px', lineHeight: '16px' }}>
              {MATRIX_TAG.text}
            </span>
          </Tooltip>
          {/* 有人工行时图例补一枚「人工」：两种来源同屏可辨（m10） */}
          {bench.some((r) => r.source === 'manual') && (
            <Tooltip title={MANUAL_TAG.hint}>
              <span style={{ fontSize: 10, fontWeight: 600, color: MANUAL_TAG.fg, background: MANUAL_TAG.bg, borderRadius: radius.pill, padding: '0 7px', lineHeight: '16px' }}>
                {MANUAL_TAG.text}
              </span>
            </Tooltip>
          )}
        </span>
      </div>

      {ownModels.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该国该产业暂无产品数据" />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
          {ownModels.map((m) => (
            <div key={m.modelId} style={{ border: `1px solid ${color.hairline}`, borderRadius: radius.control, overflow: 'hidden' }}>
              {/* 分组标题条是静态分组内衬，无选中/链接语义 → 取中性内衬 token
                  canvasSoft2（2026-11-10 UI 审计：原 #f3f8ff 无出处；蓝在此块只保留给
                  矩阵徽章的 selectSoft 语义），与默认店铺表头同一语法 */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', background: color.canvasSoft2 }}>
                <BrandDot brand={m.brand} />
                <span style={{ fontSize: 13, fontWeight: 650, color: color.ink }}>{m.modelName}</span>
                <span style={{ fontSize: fontSize.caption, color: color.mute }}>{tierLabelShort(TIER_LABELS[m.tierCode] ?? m.tierCode)}</span>
              </div>
              {m.rows.map((r) => {
                const comps = compsOf(m.modelId, r.romram);
                // 第一百九十轮：挂 .lpl-bm-row——窄屏下整行自动换行，chips 不再被「编辑」挤压裁切
                return (
                  <div
                    className="lpl-bm-row"
                    key={r.romram}
                    style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 10px', borderTop: `1px solid ${color.hairline}` }}
                  >
                    {/* 配置名列：宽度/不收缩交给 .lpl-bm-cfg（窄屏独占一行），仅保留字重与排版；
                        塌缩后穿戴无配置层级 → 留空（2026-11-10 Eason：本表只体现「外面」的干净信息） */}
                    <span className="tnum lpl-bm-cfg" style={{ fontSize: 12, fontWeight: 600, color: color.ink }}>
                      {configTextOf(r.romram)}
                    </span>
                    <span style={{ flex: 1, minWidth: 0, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {comps.length === 0 ? (
                        <span style={{ fontSize: 12, color: color.mute }}>暂无对标竞品</span>
                      ) : (
                        comps.map((b) => {
                          const p = productRowBySku(b.competitor_sku_id);
                          // 行级徽章按来源区分（m10）：人工快照里的行标「人工」，其余标「矩阵」
                          const tag = b.source === 'manual' ? MANUAL_TAG : MATRIX_TAG;
                          return (
                            <span
                              key={b.competitor_sku_id}
                              title={b.note ? `矩阵原文：${b.note}` : undefined}
                              style={{
                                display: 'inline-flex', alignItems: 'center', gap: 5, padding: '2px 8px',
                                fontSize: 12, lineHeight: '16px', color: color.body, background: color.canvas,
                                border: `1px solid ${color.hairlineStrong}`, borderRadius: radius.pill, whiteSpace: 'nowrap',
                              }}
                            >
                              {b.sort === 1 && <span style={{ color: color.link, background: selectSoft, borderRadius: 8, padding: '0 6px', fontSize: 11 }}>主竞品</span>}
                              <BrandDot brand={p?.brand ?? ''} />
                              {p ? competitorLabel(p) : b.competitor_sku_id}
                              <span title={tag.hint} style={{ fontSize: 10, fontWeight: 600, color: tag.fg, background: tag.bg, borderRadius: radius.pill, padding: '0 5px', lineHeight: '14px' }}>
                                {tag.text}
                              </span>
                            </span>
                          );
                        })
                      )}
                    </span>
                    {/* 图标按钮无可见文字：读屏念「编辑」需带型号 + 配置上下文（第一百九十轮）。
                        2026-11-11 Eason：编辑按钮恢复可点（打开对标配置弹窗，人工按组生效）；
                        2026-11-06 RBAC：查阅者仍禁编辑（保持置灰 + 说明） */}
                    <Button
                      size="small"
                      icon={<EditOutlined />}
                      disabled={!canEdit}
                      title={canEdit ? '编辑该配置的对标竞品' : '查阅者不可修改配置，请联系 GTM'}
                      aria-label={`编辑 ${[m.modelName, configTextOf(r.romram)].filter(Boolean).join(' ')} 的竞品对标`}
                      onClick={() => setEditing({ model: m, romram: r.romram })}
                    >
                      编辑
                    </Button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
      {editing && (
        <BenchConfigModal
          open
          model={editing.model}
          bands={bands}
          initialRomram={editing.romram}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
    </>
  );
}
