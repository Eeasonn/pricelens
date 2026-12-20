// ============================================================
// 采后确认独立明细表（Excel 合并单元格模式）：
// - 品牌以横向分组标题呈现，同产品纵向合并单元格；
// - 采集链接直接点开新窗口核对，新链接回填与处理操作分列，保存及刷新成功后才清草稿；
// - 右侧辅助面板仅在点击「查看截图 / 查看详情」时按需展开。
// ============================================================
import { useEffect, useRef, useMemo, useState } from 'react';
import { App } from 'antd';
import ExtLink from '../../components/ExtLink';
import { useInlineEditGuard } from '../../components/editGuard';
import { color } from '../../theme/tokens';
import type { PostDrafts } from './usePostDrafts';
import OpsBrandHeading from './OpsBrandHeading';
import type { OpsCountryOption, OpsPostReviewItem, PostResolveAction } from './opsApi';
import { groupRowsByBrandModel, isValidHttpUrl, preLinkBlockReason, shortUrl } from './opsConfig';

export interface PostReviewTreeTableProps {
  items: readonly OpsPostReviewItem[];
  countries: readonly OpsCountryOption[];
  showCountryCol: boolean;
  showDoneCol: boolean;
  showWeekCol?: boolean;
  activePostId: string | null;
  busy?: boolean;
  readOnly?: boolean;
  drafts: PostDrafts;
  onOpenSidePane: (item: OpsPostReviewItem) => void;
  onResolveInline: (
    item: OpsPostReviewItem,
    action: PostResolveAction,
    extra?: { newUrl?: string },
  ) => Promise<boolean>;
}

export default function PostReviewTreeTable({
  items,
  countries,
  showCountryCol,
  showDoneCol,
  showWeekCol = false,
  activePostId,
  busy = false,
  readOnly = false,
  drafts,
  onOpenSidePane,
  onResolveInline,
}: PostReviewTreeTableProps) {
  const { message } = App.useApp();
  const tree = useMemo(() => groupRowsByBrandModel(items), [items]);
  const countryNameMap = useMemo(() => new Map(countries.map((c) => [c.code, c.name])), [countries]);
  const [backfillBusyId, setBackfillBusyId] = useState<string | null>(null);
  const backfillGuard = useInlineEditGuard();

  const activeRow = useRef<HTMLTableRowElement>(null);
  useEffect(() => {
    activeRow.current?.scrollIntoView?.({ block: 'center', inline: 'nearest' });
  }, [activePostId]);

  const totalCols = 8 + (showWeekCol ? 1 : 0) + (showCountryCol ? 1 : 0) + (showDoneCol ? 1 : 0);

  const submitInlineBackfill = async (it: OpsPostReviewItem): Promise<void> => {
    if (busy || backfillBusyId || preLinkBlockReason(it)) return;
    const val = (drafts.get(it)?.url ?? it.newUrl ?? '').trim();
    if (!val || !isValidHttpUrl(val)) {
      message.error('请先粘贴以 http:// 或 https:// 开头的新链接');
      return;
    }
    setBackfillBusyId(it.rowId);
    try {
      await onResolveInline(it, 'backfill_url', { newUrl: val });
    } finally {
      setBackfillBusyId(null);
    }
  };

  return (
    <div className="lpl-ops-sheet-card" data-testid="ops-post-table-card">
      <div className="lpl-ops-sheet-scroll">
        <table className="lpl-ops-table lpl-ops-excel-table" data-testid="ops-post-table">
          <thead>
            <tr>
              <th className="lpl-ops-product-th">产品名称</th>
              {showWeekCol && <th>采集周</th>}
              {showCountryCol && <th style={{ width: 64 }}>国家</th>}
              <th style={{ width: 112 }}>规格</th>
              <th style={{ width: 66 }}>平台</th>
              <th style={{ width: 68 }}>问题类型</th>
              <th>采集情况</th>
              <th style={{ width: 120 }}>采集链接</th>
              {showDoneCol && <th style={{ width: 96 }}>处理结果</th>}
              <th style={{ minWidth: 220 }}>新链接回填</th>
              <th style={{ minWidth: 180 }}>操作</th>
            </tr>
          </thead>
          {tree.length === 0 ? (
            <tbody>
              <tr>
                <td colSpan={totalCols} style={{ padding: 40, textAlign: 'center', color: 'var(--pl-mute)' }}>
                  当前无记录
                </td>
              </tr>
            </tbody>
          ) : (
            tree.map((b) => (
              <tbody key={b.brand}>
                <OpsBrandHeading section="post" brand={b.brand} columns={totalCols} count={b.count} />
                {b.models.map((m) => {
                  const modelRowCount = m.items.length;
                  return m.items.map((it, rIdx) => {
                    const showModelCell = rIdx === 0;
                    const isLastRowInModel = rIdx === modelRowCount - 1;

                    const isActive = activePostId === it.rowId;
                    const draftUrl = drafts.get(it)?.url ?? it.newUrl ?? '';
                    const isDone = it.status === '已处理';
                    const blocked = preLinkBlockReason(it);
                    const backfillSaving = backfillBusyId === it.rowId;

                    const rowClass = [
                      'lpl-excel-row',
                      isActive ? 'row-active' : '',
                      isLastRowInModel ? 'lpl-model-group-end' : '',
                    ]
                      .filter(Boolean)
                      .join(' ');

                    return (
                      <tr
                        key={it.rowId}
                        ref={isActive ? activeRow : undefined}
                        className={rowClass}
                        data-testid={`post-leaf-${it.rowId}`}
                      >
                        {showModelCell && (
                          <td
                            rowSpan={modelRowCount}
                            className="lpl-merge-cell lpl-merge-model-cell"
                            data-testid={`post-model-${m.model}`}
                          >
                            <span className="lpl-merge-model-name">{m.displayName || m.model}</span>
                          </td>
                        )}

                        {showWeekCol && <td>{it.week || '—'}</td>}
                        {showCountryCol && (
                          <td style={{ whiteSpace: 'nowrap' }}>
                            {countryNameMap.get(it.cc) || it.cc}
                          </td>
                        )}
                        <td
                          style={{ whiteSpace: 'nowrap', maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis' }}
                          title={it.specText}
                        >
                          {it.specText}
                        </td>
                        <td style={{ whiteSpace: 'nowrap', fontWeight: 500 }}>{it.platform}</td>
                        <td>
                          <span
                            className={`lpl-ops-pill ${
                              it.issueType === '缺货' ? 'lpl-ops-pill-oos' : 'lpl-ops-pill-err'
                            }`}
                            style={it.issueType === '缺货' ? { background: color.warningSoft, color: color.warningInk } : undefined}
                          >
                            {it.issueType}
                          </span>
                        </td>
                        <td
                          style={{
                            color: 'var(--pl-body)',
                            maxWidth: 165,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                          title={it.summary}
                        >
                          {it.summary || '—'}
                        </td>
                        <td>
                          {it.url ? (
                            <ExtLink
                              href={it.url}
                              className="lpl-ops-url-link"
                              style={{ maxWidth: 112 }}
                              title={`${it.url}（点击在新窗口打开）`}
                              ariaLabel={`打开 ${it.model} ${it.specText} ${it.platform} 采集链接`}
                            >
                              {shortUrl(it.url)}
                            </ExtLink>
                          ) : (
                            <span className="lpl-ops-attr-empty">缺失链接</span>
                          )}
                        </td>
                        {showDoneCol && (
                          <td>
                            <span className="lpl-ops-pill lpl-ops-pill-ok">
                              {it.resolution || '已处理'}
                            </span>
                          </td>
                        )}
                        <td className="lpl-ops-post-backfill-cell" title={(!isDone && blocked) || undefined}>
                          {!isDone && !readOnly && (!blocked || drafts.get(it)?.url != null) ? (
                            <div className="lpl-ops-post-inline">
                              <input
                                data-testid={`post-url-input-${it.rowId}`}
                                className="lpl-ops-inline-input lpl-ops-post-url-input"
                                aria-label={`${it.model} ${it.specText} ${it.platform} 新链接`}
                                name={`post-backfill-${it.rowId}`}
                                autoComplete="off"
                                spellCheck={false}
                                value={draftUrl}
                                readOnly={!!blocked}
                                placeholder="粘贴新链接回车回填…"
                                disabled={busy || backfillSaving}
                                aria-busy={busy || backfillSaving}
                                onFocus={() => backfillGuard.start()}
                                onChange={(e) => {
                                  backfillGuard.start();
                                  drafts.edit(it, 'url', e.target.value);
                                }}
                                onKeyDown={(e) => backfillGuard.handleKeyDown(e, {
                                  submit: () => submitInlineBackfill(it),
                                  busy: busy || backfillSaving,
                                  cancel: () => drafts.edit(it, 'url', undefined),
                                })}
                              />
                              {!blocked && draftUrl.trim() && (
                                <button
                                  type="button"
                                  data-testid={`post-backfill-btn-${it.rowId}`}
                                  className="lpl-ops-btn lpl-ops-btn-xs lpl-ops-btn-primary"
                                  disabled={busy || backfillSaving}
                                  onClick={() => void submitInlineBackfill(it)}
                                >
                                  {backfillSaving ? '保存中…' : '保存新链'}
                                </button>
                              )}
                            </div>
                          ) : it.newUrl ? (
                            <ExtLink href={it.newUrl} ariaLabel={`打开 ${it.model} ${it.specText} ${it.platform} 新链接`}>
                              {shortUrl(it.newUrl)}
                            </ExtLink>
                          ) : (
                            <span className="lpl-ops-attr-empty">—</span>
                          )}
                        </td>
                        <td className="lpl-ops-post-actions-cell">
                          <div className="lpl-ops-post-inline">
                            {!readOnly && isDone && (
                              <button
                                type="button"
                                className="lpl-ops-row-op-btn"
                                disabled={busy}
                                onClick={() => void onResolveInline(it, 'reopen')}
                              >
                                重新打开
                              </button>
                            )}
                            {!readOnly && !isDone && (
                              <>
                                {it.issueType === '缺货' ? (
                                  <>
                                    <button
                                      type="button"
                                      className="lpl-ops-row-op-btn"
                                      disabled={busy}
                                      onClick={() => void onResolveInline(it, 'confirm_oos')}
                                    >
                                      确认缺货
                                    </button>
                                    <button
                                      type="button"
                                      className="lpl-ops-row-op-btn"
                                      disabled={busy || !!blocked}
                                      title={blocked || undefined}
                                      onClick={() => void onResolveInline(it, 'mark_na')}
                                    >
                                      标记无售
                                    </button>
                                  </>
                                ) : it.issueType === '异常价' ? (
                                  <>
                                    <button
                                      type="button"
                                      className="lpl-ops-row-op-btn"
                                      disabled={busy}
                                      onClick={() => void onResolveInline(it, 'confirm_price_ok')}
                                    >
                                      价格正常
                                    </button>
                                    <button
                                      type="button"
                                      className="lpl-ops-row-op-btn"
                                      disabled={busy}
                                      onClick={() => void onResolveInline(it, 'create_recrawl')}
                                    >
                                      申请补采
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      className="lpl-ops-row-op-btn"
                                      disabled={busy}
                                      onClick={() => void onResolveInline(it, 'keep_url')}
                                    >
                                      维持原链
                                    </button>
                                    <button
                                      type="button"
                                      className="lpl-ops-row-op-btn"
                                      disabled={busy || !!blocked}
                                      title={blocked || undefined}
                                      onClick={() => void onResolveInline(it, 'mark_na')}
                                    >
                                      标记无售
                                    </button>
                                  </>
                                )}
                              </>
                            )}
                            <button
                              type="button"
                              data-testid={`post-open-side-${it.rowId}`}
                              className="lpl-ops-row-op-btn"
                              title={it.screenshot ? '查看采集截图与详情' : '查看采集详情'}
                              onClick={() => onOpenSidePane(it)}
                            >
                              {it.screenshot ? '查看截图' : '查看详情'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  });
                })}
              </tbody>
            ))
          )}
        </table>
      </div>
    </div>
  );
}
