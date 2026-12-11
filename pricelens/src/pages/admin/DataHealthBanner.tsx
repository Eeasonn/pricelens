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
import { adminFont, formatInt, localStamp } from './adminUi';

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
  if (rejN === 0 && emptyGrpN === 0 && dpN === 0 && bmN === 0) return null;

  const handleCleanup = async (table: '国家产业默认呈现' | '对标表') => {
    setCleaning(table);
    try {
      const res = await cleanupUnresolved(table);
      const refreshed = await refreshPack();
      const msg = `已清理 ${table} ${formatInt(res.deleted)} 条失效配置（已自动备份）${refreshNote(refreshed)}`;
      if (refreshed.ok) message.success(msg);
      else message.warning(msg);
      await load();
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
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
          <span className="tnum" style={{ color: color.warningInk }}>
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
          {rejN > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span className="tnum" style={{ fontWeight: 600, color: color.ink }}>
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
                        <td className="tnum" style={{ padding: '4px 8px', color: color.body }}>{r.line || '—'}</td>
                        <td style={{ padding: '4px 8px', color: color.body }}>{r.field}</td>
                        <td style={{ padding: '4px 8px', color: color.error }}>{r.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {dpN > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <span className="tnum" style={{ fontWeight: 600, color: color.ink }}>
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
                      <Button size="small" danger icon={<DeleteOutlined />} loading={cleaning === '国家产业默认呈现'}>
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
                      <th style={{ padding: '4px 8px' }}>行ID</th>
                      <th style={{ padding: '4px 8px' }}>国家</th>
                      <th style={{ padding: '4px 8px' }}>产业</th>
                      <th style={{ padding: '4px 8px' }}>品牌 / 型号</th>
                      <th style={{ padding: '4px 8px' }}>配置</th>
                    </tr>
                  </thead>
                  <tbody>
                    {health.unresolvedDefaultPresentation.slice(0, 50).map((r) => (
                      <tr key={r.rowId} style={{ borderTop: `1px solid ${color.hairline}` }}>
                        <td className="tnum" style={{ padding: '4px 8px', color: color.mute }}>{r.rowId}</td>
                        <td style={{ padding: '4px 8px', color: color.body }}>{r.country}</td>
                        <td style={{ padding: '4px 8px', color: color.body }}>{r.industry}</td>
                        <td style={{ padding: '4px 8px', color: color.ink }}>{r.brand} {r.model}</td>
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
                <span className="tnum" style={{ fontWeight: 600, color: color.ink }}>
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
                      <Button size="small" danger icon={<DeleteOutlined />} loading={cleaning === '对标表'}>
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
                      <th style={{ padding: '4px 8px' }}>行ID</th>
                      <th style={{ padding: '4px 8px' }}>国家</th>
                      <th style={{ padding: '4px 8px' }}>产业</th>
                      <th style={{ padding: '4px 8px' }}>主品</th>
                      <th style={{ padding: '4px 8px' }}>竞品</th>
                    </tr>
                  </thead>
                  <tbody>
                    {health.unresolvedBenchmark.slice(0, 50).map((r) => (
                      <tr key={r.rowId} style={{ borderTop: `1px solid ${color.hairline}` }}>
                        <td className="tnum" style={{ padding: '4px 8px', color: color.mute }}>{r.rowId}</td>
                        <td style={{ padding: '4px 8px', color: color.body }}>{r.country}</td>
                        <td style={{ padding: '4px 8px', color: color.body }}>{r.industry}</td>
                        <td style={{ padding: '4px 8px', color: color.ink }}>{r.ownBrand} {r.ownModel}</td>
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
