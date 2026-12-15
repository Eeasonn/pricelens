// ============================================================
// 数据健康与未解析维表核对横幅（2026-12-11 Bug 2 + P2-4 / P2-5）：
// · 仅在服务器模式下检测到「CSV 错位/校验拒收行（rejects）」「整组失效跳过（droppedEmptyGroups）」
//   或「国家产业默认呈现 / 对标表引用了价格数据中不存在的型号（unresolved）」时才展示，全洁净时零占地；
// · 支持一键下载 rejects CSV、一键清理失效配置行（自动备份并实时刷新看板），或一键跳转「产品覆盖」补树。
// ============================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import { App, Button, Popconfirm } from 'antd';
import { DeleteOutlined, DownloadOutlined, DownOutlined, RightOutlined, WarningOutlined } from '@ant-design/icons';
import {
  apiErrorText,
  cleanupUnresolved,
  downloadExport,
  fetchDataHealth,
  refreshNote,
  refreshPack,
  rejectsDownloadUrl,
  type DataHealthResult,
} from '../../data/adminApi';
import { isServiceMode } from '../../data/serviceMode';
import { useConfigVersion } from '../../state/benchmark';
import { color, font, radius, space } from '../../theme/tokens';
import { adminFont, countryNameOf, formatInt, localStamp, weekLabel } from './adminUi';

const formatHealthWeekIds = (s: string): string =>
  s ? s.replace(/\b(20\d{2}(?:0[1-9]|[1-4]\d|5[0-3]))\b/g, (m) => weekLabel(m)) : s;

export default function DataHealthBanner({
  canEdit,
  onNavigateTree,
}: {
  canEdit: boolean;
  onNavigateTree: () => void;
}) {
  const { message } = App.useApp();
  const configVersion = useConfigVersion();
  const [health, setHealth] = useState<DataHealthResult | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [cleaning, setCleaning] = useState<string | null>(null);
  const cleaningRef = useRef(false);
  const reqSeqRef = useRef(0);

  const load = useCallback(async () => {
    if (!isServiceMode()) return;
    const seq = ++reqSeqRef.current;
    try {
      const res = await fetchDataHealth();
      if (seq !== reqSeqRef.current) return;
      setHealth(res);
    } catch {
      // 无权限或离线时静默不干扰日常操作
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, configVersion]);

  useEffect(
    () => () => {
      reqSeqRef.current += 1;
    },
    [],
  );

  if (!health) return null;
  const rejN = health.rejectsCount || 0;
  const emptyGrpN = health.droppedEmptyGroups || 0;
  const dpN = health.unresolvedDefaultPresentation.length;
  const bmN = health.unresolvedBenchmark.length;
  const rawSalesN = health.rawSalesRows || 0;
  const effSalesN = health.effectiveSalesRows || 0;
  const unmatchedSalesN = Math.max(0, rawSalesN - effSalesN);
  if (rejN === 0 && emptyGrpN === 0 && dpN === 0 && bmN === 0 && unmatchedSalesN === 0) return null;

  const handleCleanup = async (table: '国家产业默认呈现' | '对标表') => {
    if (cleaningRef.current) return;
    cleaningRef.current = true;
    setCleaning(table);
    try {
      const res = await cleanupUnresolved(table);
      const refreshed = await refreshPack();
      window.dispatchEvent(new CustomEvent('lpl:admin-tables-mutated', { detail: { table, deleted: res.deleted } }));
      const msg = `已清理 ${table} ${formatInt(res.deleted)} 条失效配置（已自动备份）${refreshNote(refreshed)}`;
      if (refreshed.ok) message.success(msg);
      else message.warning(msg);
      await load();
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      cleaningRef.current = false;
      setCleaning(null);
    }
  };

  const handleCleanupAll = async () => {
    if (cleaningRef.current) return;
    cleaningRef.current = true;
    setCleaning('__all__');
    try {
      let totalDeleted = 0;
      if (dpN > 0) {
        const r1 = await cleanupUnresolved('国家产业默认呈现');
        totalDeleted += r1.deleted;
      }
      if (bmN > 0) {
        const r2 = await cleanupUnresolved('对标表');
        totalDeleted += r2.deleted;
      }
      const refreshed = await refreshPack();
      window.dispatchEvent(new CustomEvent('lpl:admin-tables-mutated', { detail: { table: 'all', deleted: totalDeleted } }));
      const msg = `已批量清理全部 ${formatInt(totalDeleted)} 条失效维表配置（已自动备份）${refreshNote(refreshed)}`;
      if (refreshed.ok) message.success(msg);
      else message.warning(msg);
      await load();
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      cleaningRef.current = false;
      setCleaning(null);
    }
  };

  const handleDownloadRejects = async () => {
    try {
      await downloadExport(rejectsDownloadUrl(), `数据拒收明细-${localStamp()}.csv`);
    } catch (e) {
      message.error(apiErrorText(e));
    }
  };

  const summaryParts: string[] = [];
  if (rejN > 0) summaryParts.push(`校验拒收 ${formatInt(rejN)} 行`);
  if (emptyGrpN > 0) summaryParts.push(`整组无效跳过 ${formatInt(emptyGrpN)} 组`);
  if (dpN > 0) summaryParts.push(`默认呈现未解析 ${formatInt(dpN)} 条`);
  if (bmN > 0) summaryParts.push(`对标未解析 ${formatInt(bmN)} 条`);
  if (unmatchedSalesN > 0) summaryParts.push(`销量未匹配型号 ${formatInt(unmatchedSalesN)} 行`);

  return (
    <div
      data-testid="admin-data-health-banner"
      style={{
        marginBottom: space.md,
        border: `1px solid ${color.warningInk}`,
        borderRadius: radius.control,
        background: color.canvas,
        fontFamily: font.family,
        fontSize: adminFont.note,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: space.sm,
          padding: `${space.xs}px ${space.md}px`,
          background: color.canvasSoft,
          borderRadius: expanded ? `${radius.control}px ${radius.control}px 0 0` : radius.control,
          cursor: 'pointer',
        }}
        onClick={() => setExpanded((v) => !v)}
      >
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, flexWrap: 'wrap' }}>
          <WarningOutlined style={{ color: color.warningInk, fontSize: 13 }} />
          <span style={{ fontWeight: 600, color: color.ink }}>数据加载与维表影响核对</span>
          <span className="tnum" style={{ color: color.warningInk, fontVariantNumeric: 'tabular-nums' }}>
            {summaryParts.join(' · ')}
          </span>
        </div>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: color.body, flexShrink: 0 }}>
          <span>{expanded ? '收起明细' : '查看并处理'}</span>
          {expanded ? <DownOutlined style={{ fontSize: 10 }} /> : <RightOutlined style={{ fontSize: 10 }} />}
        </span>
      </div>

      {expanded && (
        <div style={{ padding: `${space.sm}px ${space.md}px`, display: 'flex', flexDirection: 'column', gap: space.md, borderTop: `1px solid ${color.hairline}` }}>
          {canEdit && dpN > 0 && bmN > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <span className="tnum" style={{ color: color.body, fontVariantNumeric: 'tabular-nums' }}>
                默认呈现与对标表共有 {formatInt(dpN + bmN)} 条未解析配置，可一次批量清理：
              </span>
              <Popconfirm
                title={`确认一次清理全部 ${dpN + bmN} 条失效维表配置？`}
                description="系统将自动先留存备份，清理完默认呈现与对标表后统一刷新一次看板。"
                okText="确认全部清理"
                cancelText="取消"
                onConfirm={() => void handleCleanupAll()}
              >
                <Button size="small" danger icon={<DeleteOutlined />} loading={cleaning === '__all__'} disabled={cleaning !== null} data-testid="health-cleanup-all-btn">
                  一键全部清理（{formatInt(dpN + bmN)}）
                </Button>
              </Popconfirm>
            </div>
          )}
          {rejN > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span className="tnum" style={{ fontWeight: 600, color: color.ink, fontVariantNumeric: 'tabular-nums' }}>
                  CSV 列错位 / 关键列校验拒收行（{formatInt(rejN)} 行{health.rejectsFile ? ` · ${health.rejectsFile}` : ''}）
                </span>
                <Button size="small" icon={<DownloadOutlined />} onClick={() => void handleDownloadRejects()}>
                  导出拒收 CSV
                </Button>
              </div>
              <div style={{ maxHeight: 160, overflowY: 'auto', border: `1px solid ${color.hairline}`, borderRadius: radius.control }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                  <thead>
                    <tr style={{ background: color.canvasSoft, color: color.mute, textAlign: 'left' }}>
                      <th style={{ padding: '4px 8px' }}>文件</th>
                      <th style={{ padding: '4px 8px' }}>行号</th>
                      <th style={{ padding: '4px 8px' }}>字段</th>
                      <th style={{ padding: '4px 8px' }}>原因</th>
                    </tr>
                  </thead>
                  <tbody>
                    {health.rejects.slice(0, 50).map((r, i) => (
                      <tr key={`${r.file}-${r.line}-${i}`} style={{ borderTop: `1px solid ${color.hairline}` }}>
                        <td style={{ padding: '4px 8px', color: color.ink }}>{r.file}</td>
                        <td className="tnum" style={{ padding: '4px 8px', color: color.body, fontVariantNumeric: 'tabular-nums' }}>{r.line || '—'}</td>
                        <td style={{ padding: '4px 8px', color: color.body }}>{r.field}</td>
                        <td style={{ padding: '4px 8px', color: color.error }}>{formatHealthWeekIds(r.reason)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {emptyGrpN > 0 && (
            <div
              data-testid="health-empty-groups-block"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                padding: `${space.xs + 2}px ${space.sm}px`,
                borderRadius: radius.control,
                background: color.canvasSoft,
                border: `1px solid ${color.hairline}`,
              }}
            >
              <span className="tnum" style={{ fontWeight: 600, color: color.ink, fontVariantNumeric: 'tabular-nums' }}>
                周候选组整组无效跳过（{formatInt(emptyGrpN)} 组）
              </span>
              <span style={{ color: color.body, lineHeight: 1.5 }}>
                共 <span className="tnum" style={{ fontVariantNumeric: 'tabular-nums' }}>{formatInt(emptyGrpN)}</span> 个「国家 × 平台 × 产品 × 周」取价组因组内全部候选无有效成交价或均为超低异常脏价（低于参考价阈值），在数据包构建时已被整组安全跳过，不会混入看板均价与走势。可在「价格明细 · Raw 清洗确认」核查对应周候选。
              </span>
            </div>
          )}

          {unmatchedSalesN > 0 && (
            <div
              data-testid="health-unmatched-sales-block"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 8,
                padding: `${space.xs + 2}px ${space.sm}px`,
                borderRadius: radius.control,
                background: color.canvasSoft,
                border: `1px solid ${color.hairline}`,
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span className="tnum" style={{ fontWeight: 600, color: color.ink, fontVariantNumeric: 'tabular-nums' }}>
                  销量表 · 未匹配到在库价格产品（{formatInt(unmatchedSalesN)} 行）
                </span>
                <span className="tnum" style={{ color: color.body, fontVariantNumeric: 'tabular-nums' }}>
                  销量表原始 {formatInt(rawSalesN)} 行，已匹配入包 {formatInt(effSalesN)} 行；其余 {formatInt(unmatchedSalesN)} 行因国家 / 产业 / 品牌 / 型号尚未在价格数据或产品树中登记而未计入销量面板。
                </span>
              </div>
              <Button size="small" onClick={onNavigateTree}>
                去产品覆盖核对
              </Button>
            </div>
          )}

          {dpN > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <span className="tnum" style={{ fontWeight: 600, color: color.ink, fontVariantNumeric: 'tabular-nums' }}>
                  国家产业默认呈现 · 未在价格数据中匹配到型号（{formatInt(dpN)} 条）
                </span>
                <div style={{ display: 'inline-flex', gap: 6 }}>
                  <Button size="small" onClick={onNavigateTree}>去产品覆盖补树</Button>
                  {canEdit && (
                    <Popconfirm
                      title={`确认删除这 ${dpN} 条失效默认呈现配置？`}
                      description="删除前自动留存备份，可在「备份恢复」一键还原。"
                      okText="确认清理"
                      cancelText="取消"
                      onConfirm={() => void handleCleanup('国家产业默认呈现')}
                    >
                      <Button size="small" danger icon={<DeleteOutlined />} loading={cleaning === '国家产业默认呈现'} disabled={cleaning !== null}>
                        一键清理失效行
                      </Button>
                    </Popconfirm>
                  )}
                </div>
              </div>
              <div style={{ maxHeight: 140, overflowY: 'auto', border: `1px solid ${color.hairline}`, borderRadius: radius.control }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                  <thead>
                    <tr style={{ background: color.canvasSoft, color: color.mute, textAlign: 'left' }}>
                      <th style={{ padding: '4px 8px' }}>国家</th>
                      <th style={{ padding: '4px 8px' }}>产业</th>
                      <th style={{ padding: '4px 8px' }}>品牌 / 型号</th>
                      <th style={{ padding: '4px 8px' }}>配置</th>
                    </tr>
                  </thead>
                  <tbody>
                    {health.unresolvedDefaultPresentation.slice(0, 50).map((r) => (
                      <tr key={r.rowId} style={{ borderTop: `1px solid ${color.hairline}` }}>
                        <td style={{ padding: '4px 8px', color: color.body }}>{r.country ? countryNameOf(r.country) : '产业默认'}</td>
                        <td style={{ padding: '4px 8px', color: color.body }}>{r.industry}</td>
                        <td style={{ padding: '4px 8px', color: color.ink }} title={r.rowId ? `行ID：${r.rowId}` : undefined}>
                          {r.brand} {r.model}
                        </td>
                        <td style={{ padding: '4px 8px', color: color.mute }}>{r.config || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {bmN > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <span className="tnum" style={{ fontWeight: 600, color: color.ink, fontVariantNumeric: 'tabular-nums' }}>
                  对标表 · 未在价格数据中匹配到主品/竞品型号（{formatInt(bmN)} 条）
                </span>
                <div style={{ display: 'inline-flex', gap: 6 }}>
                  <Button size="small" onClick={onNavigateTree}>去产品覆盖补树</Button>
                  {canEdit && (
                    <Popconfirm
                      title={`确认删除这 ${bmN} 条失效对标配置？`}
                      description="删除前自动留存备份，可在「备份恢复」一键还原。"
                      okText="确认清理"
                      cancelText="取消"
                      onConfirm={() => void handleCleanup('对标表')}
                    >
                      <Button size="small" danger icon={<DeleteOutlined />} loading={cleaning === '对标表'} disabled={cleaning !== null}>
                        一键清理失效行
                      </Button>
                    </Popconfirm>
                  )}
                </div>
              </div>
              <div style={{ maxHeight: 140, overflowY: 'auto', border: `1px solid ${color.hairline}`, borderRadius: radius.control }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                  <thead>
                    <tr style={{ background: color.canvasSoft, color: color.mute, textAlign: 'left' }}>
                      <th style={{ padding: '4px 8px' }}>国家</th>
                      <th style={{ padding: '4px 8px' }}>产业</th>
                      <th style={{ padding: '4px 8px' }}>主品</th>
                      <th style={{ padding: '4px 8px' }}>竞品</th>
                    </tr>
                  </thead>
                  <tbody>
                    {health.unresolvedBenchmark.slice(0, 50).map((r) => (
                      <tr key={r.rowId} style={{ borderTop: `1px solid ${color.hairline}` }}>
                        <td style={{ padding: '4px 8px', color: color.body }}>{r.country ? countryNameOf(r.country) : '—'}</td>
                        <td style={{ padding: '4px 8px', color: color.body }}>{r.industry}</td>
                        <td style={{ padding: '4px 8px', color: color.ink }} title={r.rowId ? `行ID：${r.rowId}` : undefined}>
                          {r.ownBrand} {r.ownModel}
                        </td>
                        <td style={{ padding: '4px 8px', color: color.body }}>{r.compBrand} {r.compModel} {r.compConfig}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
