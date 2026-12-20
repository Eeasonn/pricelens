// ============================================================
// 「发布到看板」弹层（数据配置与处理工具 -> 洁净看板物化发布 / 离线洁净包导出）：
// · 展示当前工作底表与收敛后洁净看板表的预览行数对比、未发布变更提醒与发布记录；
// · 支持一键物化发布（MySQL 写入 pl_dashboard_* + 元数据；CSV 写往看板目录 + 热加载）、
//   以及导出可离线投放的 10 张洁净看板 CSV + latest-pack.json + publish-manifest.json 压缩包；
// · 严守 DESIGN.md 与 tokens.ts（全令牌、无裸色值、数字与时间戳使用界面字体 + tnum）。
// ============================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, App, Button, Modal } from 'antd';
import { CloudUploadOutlined, DownloadOutlined, EyeOutlined, ReloadOutlined } from '@ant-design/icons';
import { hasDashboardSurface } from '../../appSurface';
import {
  type DashboardPublishResult,
  type DashboardPublishStatus,
  downloadDashboardBundleZip,
  fetchDashboardPublishStatus,
  publishDashboardData,
} from '../../data/publishApi';
import { fetchRawCommitStatus, noteTablesVersion } from '../../data/adminApi';
import { noteUnpublishedChanges } from '../../data/packScope';
import { hasUnsavedAdminChanges } from '../../data/serviceMode';
import { color, errorSoft, errorSoftInk, font, radius, selectAccent, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { AdminProvider, StatusTag, adminFont, formatInt, formatTs } from './adminUi';

interface PublishDashboardModalProps {
  open: boolean;
  onClose: () => void;
  onPreviewDraft?: () => void;
  onPublished?: () => void;
}

export default function PublishDashboardModal({ open, onClose, onPreviewDraft, onPublished }: PublishDashboardModalProps) {
  const { message } = App.useApp();
  const [status, setStatus] = useState<DashboardPublishStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const actionBusyRef = useRef(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<DashboardPublishResult | null>(null);
  const [fallbackPendingRaw, setFallbackPendingRaw] = useState(false);
  const loadSeqRef = useRef(0);

  const loadStatus = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setStatus(null);
    setFallbackPendingRaw(false);
    setErrorMsg(null);
    try {
      const s = await fetchDashboardPublishStatus();
      if (!s?.tablesVersion || !s.preview) throw new Error('未能核对待发布数据，请刷新状态');
      let pendingRaw = Boolean(s.hasPendingRawCommit);
      if (s.hasPendingRawCommit === undefined) {
        const rawSt = await fetchRawCommitStatus();
        if (rawSt.tablesVersion !== s.tablesVersion) throw new Error('待发布数据有变化，请刷新状态');
        pendingRaw = Boolean(rawSt.hasPendingRawCommit);
      }
      if (seq !== loadSeqRef.current) return;
      setFallbackPendingRaw(pendingRaw);
      setStatus(s);
      noteUnpublishedChanges(
        Boolean(
          s.hasUnpublishedChanges ||
            pendingRaw ||
            (s.workTablesVersion && (!s.lastPublish || s.lastPublish.workTablesVersion !== s.workTablesVersion)),
        ),
      );
    } catch (e) {
      if (seq !== loadSeqRef.current) return;
      setErrorMsg(e instanceof Error ? e.message : '读取发布状态失败');
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      setStatus(null);
      loadSeqRef.current += 1;
      return;
    }
    setLastResult(null);
    void loadStatus();
    return () => {
      loadSeqRef.current += 1;
    };
  }, [open, loadStatus]);

  const hasUnsaved = open && (typeof hasUnsavedAdminChanges === 'function' ? hasUnsavedAdminChanges() : false);

  const hasPendingRaw = Boolean(status?.hasPendingRawCommit ?? fallbackPendingRaw);

  const handlePublish = async () => {
    if (hasUnsaved || loading || !status?.tablesVersion || actionBusyRef.current) return;
    actionBusyRef.current = true;
    setPublishing(true);
    setErrorMsg(null);
    setLastResult(null);
    try {
      const res = await publishDashboardData('auto', {
        expectedVersion: status.tablesVersion,
        ...(hasPendingRaw ? { commitRawFirst: true } : {}),
      });
      noteTablesVersion(res.tablesVersion);
      setLastResult(res);
      setFallbackPendingRaw(false);
      noteUnpublishedChanges(false);
      message.success(`已发布到看板（${formatInt(res.manifest.dashboardPriceRows)} 行）`);
      onPublished?.();
      await loadStatus();
    } catch (e) {
      if ((e as { status?: number } | null)?.status === 409) {
        setStatus(null);
        setFallbackPendingRaw(false);
        setErrorMsg('数据已变更，请刷新状态后重新核对。');
      } else {
        setErrorMsg(e instanceof Error ? e.message : '发布失败');
      }
    } finally {
      actionBusyRef.current = false;
      setPublishing(false);
    }
  };

  const handleExportZip = async () => {
    if (hasUnsaved || actionBusyRef.current) return;
    actionBusyRef.current = true;
    setExporting(true);
    setErrorMsg(null);
    try {
      const { filename } = await downloadDashboardBundleZip();
      message.success(`已导出洁净看板数据包：${filename}`);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : '导出失败');
    } finally {
      actionBusyRef.current = false;
      setExporting(false);
    }
  };

  const preview = status?.preview;
  const lastPub = status?.lastPublish;
  const hasUnpublishedChanges = Boolean(
    status && status.workTablesVersion && (!lastPub || lastPub.workTablesVersion !== status.workTablesVersion),
  );
  const targetTitle = status?.targetKind === 'mysql' ? 'MySQL 洁净看板表（pl_dashboard_*）' : '看板 CSV 数据目录';

  return (
    <Modal
      open={open}
      onCancel={() => {
        if (!publishing && !exporting) onClose();
      }}
      closable={!publishing && !exporting}
      maskClosable={!publishing && !exporting}
      footer={null}
      width={620}
      destroyOnHidden
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: space.sm }}>
          <span style={{ fontSize: adminFont.title, fontWeight: 600, color: color.ink }}>发布洁净数据到看板</span>
          {status && (
            <StatusTag tone={hasPendingRaw ? 'warn' : hasUnpublishedChanges ? 'dirty' : 'ok'}>
              {hasPendingRaw
                ? 'Raw 清洗区有待写入并发布'
                : hasUnpublishedChanges
                  ? '工作表有待发布改动'
                  : '看板已同步最新工作表'}
            </StatusTag>
          )}
        </div>
      }
    >
      <AdminProvider>
        {hasUnsaved && (
          <Alert
            type="warning"
            showIcon
            data-testid="publish-unsaved-warning"
            message="当前页面有待保存修改"
            description="直接发布或导出洁净数据包不会包含屏幕上的待保存草稿。请先关闭弹窗并在当前页面点击「保存」（或放弃修改）后再执行发布。"
            style={{ marginBottom: space.md }}
          />
        )}
        {hasPendingRaw && (
          <Alert
            type="warning"
            showIcon
            data-testid="publish-pending-raw-warning"
            message="检测到 Raw 清洗区有待写入展示明细的采信结果，点击下方按钮将一并合入展示明细并发布到正式看板"
            style={{ marginBottom: space.md }}
          />
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: space.md, fontFamily: font.family, fontSize: adminFont.body, color: color.body }}>
          {/* 1. 目标通道说明 */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: space.sm,
              padding: `${space.sm}px ${space.md}px`,
              background: color.canvasSoft2,
              border: `1px solid ${color.hairline}`,
              borderRadius: radius.control,
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: space.xs, flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 600, color: color.ink }}>发布目标：</span>
                <span>{targetTitle}</span>
              </div>
              <span
                className="tnum"
                title={status?.targetLabel}
                style={{ fontSize: adminFont.note, color: color.mute, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              >
                {status ? status.targetLabel : loading ? '正在读取发布配置…' : '请刷新状态'}
              </span>
            </div>
            <Button size="small" icon={<ReloadOutlined />} loading={loading} disabled={publishing || exporting} onClick={() => void loadStatus()}>
              刷新状态
            </Button>
          </div>

          {/* 2. 数据口径与剥离清单 */}
          <div
            role="note"
            style={{
              padding: `${space.sm}px ${space.md}px`,
              background: selectSoft,
              borderLeft: `2px solid ${selectAccent}`,
              borderRadius: radius.control,
              color: selectSoftInk,
              fontSize: adminFont.note,
              lineHeight: 1.55,
            }}
          >
            {status?.appMode === 'full'
              ? '当前为合体部署模式：直接编辑/导入「展示明细（30 列，含系列/配置5/SKU/店铺）」、在 Raw 清洗区点击「确认清洗并写入展示明细」或修改 9 张共享维表后，看板已自动同步生效。此处可用于向外部独立看板强制同步或导出离线 10 表洁净包。'
              : '发布以当前「看板价格表」30 列（含系列/配置1..5/SKU/店铺）与 9 张共享维表为真源，不含「颜色 / 版本 / 版本说明 / 采信」与运维表。'}
          </div>

          {/* 3. 行数收敛预览卡片 */}
          {preview && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                gap: space.sm,
              }}
            >
              <MetricTile label="工作价格主表" value={`${formatInt(preview.workRows)} 行`} />
              <MetricTile label="洁净看板价格" value={`${formatInt(preview.dashboardRows)} 行`} highlight />
              <MetricTile label="折叠多版本" value={`${formatInt(preview.collapsedVersions)} 条`} />
              <MetricTile label="采信优先组" value={`${formatInt(preview.trustedUsedCount)} 组`} />
            </div>
          )}

          {preview && (preview.invalidSkipped > 0 || (preview.droppedEmptyGroups ?? 0) > 0) && (
            <div className="tnum" style={{ fontSize: adminFont.note, color: color.warningInk }}>
              {preview.invalidSkipped > 0 && `另有 ${formatInt(preview.invalidSkipped)} 条缺少必填/有效价格的工作行在发布时自动跳过`}
              {preview.invalidSkipped > 0 && (preview.droppedEmptyGroups ?? 0) > 0 ? '；' : ''}
              {(preview.droppedEmptyGroups ?? 0) > 0 && `其中 ${formatInt(preview.droppedEmptyGroups ?? 0)} 个周候选组因全部候选无效被整组跳过`}
              。
            </div>
          )}

          {/* 4. 最近一次发布元数据 */}
          <div
            style={{
              padding: `${space.sm}px ${space.md}px`,
              border: `1px solid ${color.hairline}`,
              borderRadius: radius.control,
              background: color.canvas,
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: space.sm,
              fontSize: adminFont.note,
            }}
          >
            {lastPub ? (
              <>
                <span className="tnum" style={{ color: color.ink }}>
                  最近发布版本：<strong>{lastPub.publishVersion}</strong>
                  {lastPub.dashboardPriceSource && (
                    <span style={{ marginLeft: 8, color: color.mute }}>
                      （{lastPub.dashboardPriceSource === 'direct-maintained' ? '展示明细直维' : '工作价格表折叠'}）
                    </span>
                  )}
                </span>
                <span className="tnum" style={{ color: color.mute }}>
                  时间 {formatTs(lastPub.publishedAt)} · 操作人 {lastPub.operator || 'system'}
                  {lastPub.effectiveSalesRows != null && lastPub.tableCounts?.['销量表'] != null && (
                    <> · 有效销量 {formatInt(lastPub.effectiveSalesRows)} / 原始 {formatInt(lastPub.tableCounts['销量表'])} 行</>
                  )}
                </span>
              </>
            ) : (
              <span style={{ color: color.mute }}>尚未向独立看板执行过发布（首次请点击下方「立即发布到看板」）。</span>
            )}
          </div>

          {/* 5. 反馈条 */}
          {errorMsg && (
            <div
              role="alert"
              data-testid="publish-modal-error"
              style={{
                padding: `${space.sm}px ${space.md}px`,
                background: errorSoft,
                color: errorSoftInk,
                borderRadius: radius.control,
                fontSize: adminFont.body,
              }}
            >
              {errorMsg}
            </div>
          )}

          {lastResult?.ok && (
            <div
              role="status"
              data-testid="publish-modal-success"
              style={{
                padding: `${space.sm}px ${space.md}px`,
                background: selectSoft,
                color: selectSoftInk,
                borderRadius: radius.control,
                fontSize: adminFont.body,
              }}
              className="tnum"
            >
              发布成功：已向 {lastResult.targetLabel} 写入 {formatInt(lastResult.manifest.dashboardPriceRows)} 行洁净价格（版本 {lastResult.manifest.publishVersion}），独立看板将在下次轮询或刷新时热加载。
            </div>
          )}

          {/* 6. 操作栏 */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: space.sm, paddingTop: space.xs }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: space.xs, flexWrap: 'wrap' }}>
              <Button
                data-testid="publish-export-zip-btn"
                icon={<DownloadOutlined />}
                loading={exporting}
                disabled={hasUnsaved || publishing || loading}
                onClick={() => void handleExportZip()}
              >
                导出洁净数据包 (.zip)
              </Button>
              {hasDashboardSurface() && onPreviewDraft && (
                <Button
                  data-testid="publish-preview-draft-btn"
                  icon={<EyeOutlined />}
                  disabled={publishing || exporting}
                  onClick={onPreviewDraft}
                >
                  预检待发布看板
                </Button>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: space.sm }}>
              <Button onClick={onClose} disabled={publishing || exporting}>
                关闭
              </Button>
              <Button
                type="primary"
                data-testid="publish-confirm-btn"
                icon={<CloudUploadOutlined />}
                loading={publishing}
                disabled={hasUnsaved || exporting || loading || !status?.tablesVersion}
                onClick={() => void handlePublish()}
              >
                {hasPendingRaw ? '写入展示明细并发布到看板' : '立即发布到看板'}
              </Button>
            </div>
          </div>
        </div>
      </AdminProvider>
    </Modal>
  );
}

function MetricTile({ label, value, highlight = false }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div
      style={{
        padding: `${space.sm}px ${space.sm + 2}px`,
        borderRadius: radius.control,
        border: `1px solid ${highlight ? selectSoft : color.hairline}`,
        background: highlight ? selectSoft : color.canvasSoft2,
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
      }}
    >
      <span style={{ fontSize: adminFont.note, color: highlight ? selectSoftInk : color.mute }}>{label}</span>
      <span className="tnum" style={{ fontSize: adminFont.title, fontWeight: 600, color: highlight ? selectSoftInk : color.ink }}>
        {value}
      </span>
    </div>
  );
}
