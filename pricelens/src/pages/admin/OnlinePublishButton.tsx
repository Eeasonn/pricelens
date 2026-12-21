import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { App, Modal, Spin, Tooltip } from 'antd';
import { CloudUploadOutlined, ImportOutlined, LoadingOutlined } from '@ant-design/icons';
import { color, fontSize, radius, space } from '../../theme/tokens';
import { fetchOnlineStatus, publishOnline, type OnlinePublishStatus } from '../../data/publishApi';
import { hasUnsavedAdminChanges } from '../../data/serviceMode';
import { ifMatchHeaders, noteTablesVersion } from '../../data/adminApi';
import { CONFIG_CHANGED_EVENT } from '../../state/lplKeys';
import { writeUrlPatch } from '../../state/urlSync';

const PriceImport = lazy(() => import('./ImportExportPage').then(module => ({ default: module.ImportPanel })));

const phases: Record<string, string> = {
  preparing: '生成看板',
  checking: '核对周次',
  relay: '云端复核',
  uploading: '上传看板',
  deploying: '正在上线',
  verifying: '核对线上结果',
};

export default function OnlinePublishButton({ onPricesImported }: { onPricesImported?: () => void }) {
  const { message } = App.useApp();
  const [job, setJob] = useState<OnlinePublishStatus | null>(null);
  const [starting, setStarting] = useState(false);
  const [pollError, setPollError] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const busy = useRef(false);
  const awaiting = useRef(false);

  useEffect(() => {
    const recheck = () => setRevision(previous => previous + 1);
    window.addEventListener(CONFIG_CHANGED_EVENT, recheck);
    return () => window.removeEventListener(CONFIG_CHANGED_EVENT, recheck);
  }, []);

  useEffect(() => {
    if (starting) return;
    let timer: number | undefined;
    let live = true;
    const refresh = async () => {
      try {
        const next = await fetchOnlineStatus();
        if (!live || busy.current) return;
        setJob(next);
        setPollError(false);
        if (next.active) awaiting.current = true;
        if (awaiting.current && !next.active) {
          awaiting.current = false;
          if (next.phase === 'success') {
            const count = next.weekRows?.toLocaleString('zh-CN');
            void message.success((next.unchanged ? '线上已是最新版本' : '发布成功') + '，W' + next.week?.slice(-2) + ' 共 ' + count + ' 条价格');
          } else if (next.phase === 'error') {
            void message.error(next.message || '发布未完成');
          }
          if (next.sourceVersion === next.tablesVersion) noteTablesVersion(next.tablesVersion);
          window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
        }
        if (!next.active) return;
      } catch {
        if (!live) return;
        setPollError(true);
      }
      timer = window.setTimeout(refresh, 3000);
    };
    void refresh();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [message, starting, revision]);

  const start = async () => {
    if (busy.current || job?.active) return;
    if (hasUnsavedAdminChanges()) {
      void message.warning('请先保存当前编辑，再发布到 GitHub.io');
      return;
    }
    busy.current = true;
    setStarting(true);
    try {
      const expected = ifMatchHeaders()['If-Match']?.replace(/"/g, '') || job?.tablesVersion;
      if (!expected) throw new Error('尚未读到工作表版本，请稍后重试');
      const next = await publishOnline(expected);
      awaiting.current = true;
      setJob(next);
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '发布请求未完成，请稍后重试');
    } finally {
      busy.current = false;
      setStarting(false);
    }
  };

  if (!job?.enabled && !pollError) return null;
  const waiting = Boolean(starting || job?.active);
  const disabled = waiting || pollError;
  const label = pollError ? '重新连接中' : waiting ? (phases[job?.phase ?? ''] ?? '提交中') : '发布到 GitHub.io';
  const failed = job?.phase === 'error';
  const title = failed ? job.message : '更新本机看板，并将正式价格公开到各国同事使用的原网址';
  return (
    <>
      {job?.phase === 'success' && job.week && job.sourceVersion === job.tablesVersion && !waiting && (
        <a href={job.site} target="_blank" rel="noopener noreferrer" data-testid="header-online-receipt"
          style={{ color: color.body, fontSize: fontSize.caption, whiteSpace: 'nowrap' }}
          title={job.week + ' · ' + job.weekRows?.toLocaleString('zh-CN') + ' 条价格，打开线上看板'}>
          W{job.week.slice(-2)} 已上线
        </a>
      )}
      {failed && !waiting && <Tooltip title={job.message}><span role="status"
        style={{ color: color.warningInk, fontSize: fontSize.caption, whiteSpace: 'nowrap' }}>未确认上线</span></Tooltip>}
      {onPricesImported && (
        <button type="button" data-testid="ops-import-prices" disabled={disabled}
          onClick={() => {
            if (hasUnsavedAdminChanges()) {
              void message.warning('请先保存当前编辑，再导入价格');
              return;
            }
            setImportOpen(true);
          }}
          style={{
            height: 24, padding: '0 10px', border: '1px solid ' + color.hairline, borderRadius: radius.pill,
            color: color.ink, background: color.canvas, font: 'inherit', fontSize: fontSize.caption,
            cursor: disabled ? 'wait' : 'pointer', display: 'inline-flex',
            alignItems: 'center', gap: space.xs, whiteSpace: 'nowrap', flexShrink: 0,
          }}
        >
          <ImportOutlined />导入价格
        </button>
      )}
      {importOpen && onPricesImported && (
        <Modal title="导入价格" open onCancel={() => { if (!importBusy) setImportOpen(false); }}
          closable={!importBusy} maskClosable={!importBusy} keyboard={!importBusy} footer={null}
          width={920} style={{ top: 24, maxWidth: 'calc(100vw - 32px)' }}
          styles={{ body: { maxHeight: 'calc(100vh - 150px)', overflowY: 'auto', overflowX: 'hidden' } }}>
          <Suspense fallback={<Spin />}>
            <PriceImport tables={['看板价格表', '价格主表']} canEdit bare onBusyChange={setImportBusy}
              onDone={() => {
                onPricesImported();
                window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
              }}
              onPublishOnline={() => {
                if (disabled || importBusy) return;
                setImportOpen(false);
                void start();
              }}
              onGoRawClean={() => {
                setImportOpen(false);
                writeUrlPatch({ p: 'config', s: 'price', view: 'judge', sub: null }, { push: true });
                window.dispatchEvent(new PopStateEvent('popstate'));
              }}
            />
          </Suspense>
        </Modal>
      )}
      <Tooltip title={title}>
        <button
          type="button"
          data-testid="header-online-publish"
          disabled={disabled}
          aria-busy={waiting}
          onClick={() => void start()}
          style={{
            height: 24, padding: '0 10px', border: '1px solid ' + color.ink, borderRadius: radius.pill,
            background: color.ink, color: color.onPrimary, font: 'inherit', fontSize: fontSize.caption,
            fontWeight: 600, cursor: disabled ? 'wait' : 'pointer', display: 'inline-flex',
            alignItems: 'center', gap: space.xs, whiteSpace: 'nowrap', flexShrink: 0,
          }}
        >
          {disabled ? <LoadingOutlined /> : <CloudUploadOutlined />}
          <span aria-live="polite">{label}</span>
        </button>
      </Tooltip>
    </>
  );
}
