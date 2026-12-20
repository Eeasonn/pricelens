// ============================================================
// 采前产品与链接维护表（Excel 平台宽表 + 合并单元格模式）：
// - 各电商平台作为独立列横向展开（支持表头「+ 新增平台」动态加列）；
// - 品牌以横向分组标题呈现，同产品多规格纵向合并「产品名称」单元格；
// - 每个「规格 × 平台」单元格由常驻铅笔进入编辑，网址新窗口打开；无售/恢复集中在最右操作列；
// - 上一自然周的渠道价格与实际结果独立于当前链接，其他周的记录留在采后确认。
// ============================================================
import { useEffect, useMemo, useRef, useState } from 'react';
import { App, Dropdown } from 'antd';
import { EditOutlined, MoreOutlined, PlusOutlined } from '@ant-design/icons';
import ExtLink from '../../components/ExtLink';
import { compareRomram } from '../../components/ProductCascader/tree';
import { useInlineEditGuard } from '../../components/editGuard';
import OpsBrandHeading from './OpsBrandHeading';
import { useOpsDraftGuard } from './usePostDrafts';
import { postHintsOf, type OpsPreLinkRow } from './opsApi';
import {
  OPS_INDUSTRY_COLUMNS,
  formatOpsSpec,
  groupRowsByBrandModel,
  isValidHttpUrl,
  readOpsSpecInput,
  shortUrl,
  type ConfigSlotKey,
  type OpsIndustry,
  type OpsIndustryColumn,
} from './opsConfig';

export interface OpsMatrixSkuRow {
  skuKey: string;
  cc: string;
  industry: OpsIndustry;
  brand: string;
  series: string;
  model: string;
  displayName: string;
  c1: string;
  c2: string;
  c3: string;
  c4: string;
  c5: string;
  cellsByPlatform: Record<string, OpsPreLinkRow>;
  allRows: OpsPreLinkRow[];
  allRowIds: string[];
}

function ProductAddress({ url }: { url: string }) {
  const label = shortUrl(url);
  const split = label.indexOf(' · ');
  if (split < 0) return <>{label}</>;
  const item = label.slice(split + 3);
  return (
    <>
      <span className={item.length > 13 ? 'lpl-ops-long-item-id' : undefined}>{item}</span>
      <span className="lpl-ops-item-host"> · {label.slice(0, split)}</span>
    </>
  );
}

export function skuKeyOf(r: {
  brand: string;
  model: string;
  c1?: string;
  c2?: string;
  c3?: string;
  c4?: string;
  c5?: string;
}): string {
  return JSON.stringify([
    (r.brand ?? '').trim().toLowerCase(),
    (r.model ?? '').trim().toLowerCase(),
    (r.c1 ?? '').trim().toLowerCase(),
    (r.c2 ?? '').trim().toLowerCase(),
    (r.c3 ?? '').trim().toLowerCase(),
    (r.c4 ?? '').trim().toLowerCase(),
    (r.c5 ?? '').trim().toLowerCase(),
  ]);
}

export function buildMatrixSkuRows(rows: readonly OpsPreLinkRow[]): OpsMatrixSkuRow[] {
  const map = new Map<string, OpsMatrixSkuRow>();
  for (const r of rows) {
    const sk = skuKeyOf(r);
    let entry = map.get(sk);
    if (!entry) {
      entry = {
        skuKey: sk,
        cc: r.cc,
        industry: r.industry,
        brand: r.brand,
        series: r.series,
        model: r.model,
        displayName: r.displayName || r.model,
        c1: r.c1,
        c2: r.c2,
        c3: r.c3,
        c4: r.c4,
        c5: r.c5,
        cellsByPlatform: Object.create(null),
        allRows: [],
        allRowIds: [],
      };
      map.set(sk, entry);
    } else if (!entry.displayName && r.displayName) {
      entry.displayName = r.displayName;
    }
    if (r.platform) {
      entry.cellsByPlatform[r.platform] = r;
    }
    entry.allRows.push(r);
    if (r.rowId) entry.allRowIds.push(r.rowId);
  }
  return Array.from(map.values());
}

export interface PreLinksTreeTableProps {
  industry: OpsIndustry;
  skus: readonly OpsMatrixSkuRow[];
  platforms: readonly string[];
  savingKey: string | null;
  showAllSpecs?: boolean;
  collectionWeek?: string;
  readOnly?: boolean;
  onJumpToPostHint: (postId: string, week: string, row: OpsPreLinkRow) => void;
  onEditSkuAttr: (sku: OpsMatrixSkuRow, slot: ConfigSlotKey, value: string) => Promise<boolean>;
  onEditCellUrl: (sku: OpsMatrixSkuRow, platform: string, existingCell: OpsPreLinkRow | null, url: string, original: OpsPreLinkRow | null) => Promise<boolean>;
  onToggleCellNa: (sku: OpsMatrixSkuRow, platform: string, existingCell: OpsPreLinkRow | null) => void;
  onDeleteSku: (sku: OpsMatrixSkuRow) => void;
  onAddPlatform: (platformName: string) => Promise<boolean>;
  onOpenAddProduct: (sku?: OpsMatrixSkuRow) => void;
}

type EditingTarget =
  | { kind: 'attr'; skuKey: string; slot: ConfigSlotKey }
  | { kind: 'url'; skuKey: string; platform: string; original: OpsPreLinkRow | null }
  | null;

function sortModelSkus(items: readonly OpsMatrixSkuRow[]): OpsMatrixSkuRow[] {
  return [...items].sort((a, b) => {
    return compareRomram(a.c1, b.c1) || a.c2.localeCompare(b.c2)
      || a.c3.localeCompare(b.c3) || a.c4.localeCompare(b.c4) || a.c5.localeCompare(b.c5);
  });
}

const amount = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 });

function weeklyIssueText(kind: string, hasPrice: boolean): string {
  // 汇总规格下，另一颜色或来源页的缺货不能代表整款缺货。
  if (kind === '缺货' && hasPrice) return '另有缺货记录';
  if (kind === '需换链') return hasPrice ? '另有链接异常' : '链接不符';
  return kind;
}

function CollectionResult({ sku, platforms, week, onJump }: {
  sku: OpsMatrixSkuRow;
  platforms: readonly string[];
  week?: string;
  onJump: PreLinksTreeTableProps['onJumpToPostHint'];
}) {
  if (!week) return null;
  return platforms.map((channel) => {
    const cell = sku.cellsByPlatform[channel];
    if (!cell) return null;
    const hints = postHintsOf(cell).filter((hint) => hint.week === week);
    const kinds = new Set([...(cell.weekIssues ?? []), ...hints.map((hint) => hint.issueType)]);
    const price = cell.weekPrice;
    if (!price && !kinds.size) return null;
    const range = price && Number(price.low) !== Number(price.high);
    return (
      <div key={cell.rowId || channel} className="lpl-ops-week-line">
        {platforms.length > 1 && <span className="lpl-ops-week-platform">{channel}</span>}
        <div className="lpl-ops-week-values">
          {price && (
            <span className="lpl-ops-week-price">
              {price.currency} {amount.format(Number(price.low))}
              {range && <>–{amount.format(Number(price.high))}</>}
            </span>
          )}
          {[...kinds].map((kind) => {
            const hint = hints.find((item) => item.issueType === kind);
            const label = weeklyIssueText(kind, Boolean(price));
            return hint ? (
              <button
                key={kind}
                type="button"
                className="lpl-ops-week-issue"
                aria-label={`${channel} ${week} ${label}，查看采后记录`}
                title={hint.summary || label}
                onClick={() => onJump(hint.postId, week, cell)}
              >
                {label}
              </button>
            ) : <span key={kind}>{label}</span>;
          })}
        </div>
      </div>
    );
  });
}

export default function PreLinksTreeTable({
  industry,
  skus,
  platforms,
  savingKey,
  collectionWeek,
  showAllSpecs,
  readOnly = false,
  onJumpToPostHint,
  onEditSkuAttr,
  onEditCellUrl,
  onToggleCellNa,
  onDeleteSku,
  onAddPlatform,
  onOpenAddProduct,
}: PreLinksTreeTableProps) {
  const { message } = App.useApp();
  const indCols = (OPS_INDUSTRY_COLUMNS[industry] ?? []).filter(
    (col) => showAllSpecs || col.required || skus.some((sku) => Boolean(sku[col.key])),
  );
  const tree = useMemo(
    () =>
      groupRowsByBrandModel(skus).map((b) => ({
        ...b,
        models: b.models.map((m) => ({ ...m, items: sortModelSkus(m.items) })),
      })),
    [skus],
  );

  const [editing, setEditing] = useState<EditingTarget>(null);
  const [draftVal, setDraftVal] = useState('');
  const [cellSaving, setCellSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const urlDraftTouchedRef = useRef(false);
  const initialValue = useRef('');
  // 失败后刷新可能已拿到别人的新值。切换焦点不能用新版本号再提交原草稿。
  const requireExplicitRetry = useRef(false);
  const urlEditGuard = useInlineEditGuard();
  const attrEditGuard = useInlineEditGuard();

  const [addingPlat, setAddingPlat] = useState(false);
  const [newPlatName, setNewPlatName] = useState('');
  const [addingPlatBusy, setAddingPlatBusy] = useState(false);
  const newPlatInputRef = useRef<HTMLInputElement | null>(null);
  useOpsDraftGuard((!!editing && draftVal !== initialValue.current) || (addingPlat && !!newPlatName.trim()));

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  useEffect(() => {
    if (addingPlat && newPlatInputRef.current) {
      newPlatInputRef.current.focus();
    }
  }, [addingPlat]);

  const startAttrEdit = (sku: OpsMatrixSkuRow, col: OpsIndustryColumn): void => {
    if (readOnly || cellSaving) return;
    const cur = sku[col.key] || '';
    requireExplicitRetry.current = false;
    attrEditGuard.start();
    initialValue.current = cur;
    setDraftVal(cur);
    setEditing({ kind: 'attr', skuKey: sku.skuKey, slot: col.key });
  };

  const startUrlEdit = (sku: OpsMatrixSkuRow, platform: string, cell: OpsPreLinkRow | null, pasted?: string): void => {
    if (readOnly || cellSaving) return;
    if (pasted && /\s/.test(pasted.trim())) {
      message.error('每个渠道只填一个完整商品链接');
      return;
    }
    const isNa = cell?.salesStatus === '该渠道不售';
    urlDraftTouchedRef.current = pasted != null;
    requireExplicitRetry.current = false;
    urlEditGuard.start();
    initialValue.current = isNa ? '' : cell?.url || '';
    setDraftVal(pasted ?? initialValue.current);
    setEditing({ kind: 'url', skuKey: sku.skuKey, platform, original: cell });
  };

  const commitAttr = async (sku: OpsMatrixSkuRow, col: OpsIndustryColumn, raw: string): Promise<void> => {
    if (raw.trim() === sku[col.key].trim()) {
      setEditing(null);
      return;
    }
    const { value, error } = readOpsSpecInput(col, raw);
    if (error) {
      message.error(error);
      return;
    }
    if (value === sku[col.key].trim()) {
      setEditing(null);
      return;
    }
    setCellSaving(true);
    try {
      requireExplicitRetry.current = true;
      if (await onEditSkuAttr(sku, col.key, value)) setEditing(null);
    } finally {
      setCellSaving(false);
    }
  };

  const commitUrl = async (
    sku: OpsMatrixSkuRow,
    platform: string,
    cell: OpsPreLinkRow | null,
    rawUrl: string,
    explicitSubmit = false,
  ): Promise<void> => {
    try {
      const trimmed = rawUrl.trim();
      if (trimmed && !isValidHttpUrl(trimmed)) {
        message.error('链接须以 http:// 或 https:// 开头');
        await Promise.resolve();
        return;
      }
      const prevUrl = (cell?.url || '').trim();
      const isNa = cell?.salesStatus === '该渠道不售';
      if ((!cell && !trimmed) || (isNa && !trimmed && !urlDraftTouchedRef.current && !explicitSubmit) || trimmed === prevUrl) {
        urlEditGuard.cancel();
        setEditing(null);
        return;
      }
      setCellSaving(true);
      requireExplicitRetry.current = true;
      const original = editing?.kind === 'url' ? editing.original : cell;
      const saved = await onEditCellUrl(sku, platform, cell, trimmed, original);
      if (saved) {
        urlEditGuard.cancel();
        setEditing(null);
      }
    } finally {
      setCellSaving(false);
    }
  };

  const submitNewPlatform = async (): Promise<void> => {
    const trimmed = newPlatName.trim();
    if (!trimmed) {
      setAddingPlat(false);
      return;
    }
    if (platforms.some((p) => p.toLowerCase() === trimmed.toLowerCase())) {
      message.info(`平台「${trimmed}」已在表格列中`);
      setNewPlatName('');
      setAddingPlat(false);
      return;
    }
    setAddingPlatBusy(true);
    try {
      if (!await onAddPlatform(trimmed)) return;
      setNewPlatName('');
      setAddingPlat(false);
    } finally {
      setAddingPlatBusy(false);
    }
  };

  const renderChannel = (sku: OpsMatrixSkuRow, platform: string) => {
    const cell = sku.cellsByPlatform[platform] ?? null;
    const isEditing = editing?.kind === 'url' && editing.skuKey === sku.skuKey && editing.platform === platform;
    const isNa = cell?.salesStatus === '该渠道不售';
    const spec = formatOpsSpec(industry, sku);
    const id = cell?.rowId || `${sku.skuKey}__${platform}`;
    const editorName = `${sku.displayName} ${spec} ${platform} 商品链接`;
    return (
      <td key={platform} className="lpl-ops-url-cell lpl-ops-plat-cell-td">
        <div
          data-testid={`pre-url-cell-${id}`}
          data-platform={platform}
          className="lpl-ops-address"
          tabIndex={readOnly || isEditing || isNa || cell?.url ? undefined : 0}
          aria-label={`${sku.displayName} ${spec} ${platform} 链接`}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget || e.key !== 'Enter' || isNa || cell?.url) return;
            e.preventDefault();
            startUrlEdit(sku, platform, cell);
          }}
          onPaste={(e) => {
            if (readOnly || isEditing || cellSaving || isNa || cell?.url) return;
            const pasted = e.clipboardData.getData('text');
            if (!pasted) return;
            e.preventDefault();
            startUrlEdit(sku, platform, cell, pasted);
          }}
          title={isNa ? `${platform} 该渠道无售` : readOnly ? cell?.url : `使用铅笔编辑 ${platform} 链接（回车保存）`}
        >

          {isEditing ? (
            <input
              ref={inputRef}
              data-testid={`pre-url-input-${id}`}
              className="lpl-ops-inline-input"
              name={`product-link-${id}`}
              aria-label={editorName}
              autoComplete="off"
              spellCheck={false}
              disabled={cellSaving}
              aria-busy={cellSaving}
              value={draftVal}
              placeholder={`粘贴 ${platform} 链接（https://...），回车保存`}
              onPaste={(e) => {
                if (/\s/.test(e.clipboardData.getData('text').trim())) {
                  e.preventDefault();
                  message.error('每个渠道只填一个完整商品链接');
                }
              }}
              onChange={(e) => {
                urlDraftTouchedRef.current = true;
                setDraftVal(e.target.value);
              }}
              onKeyDown={(e) => urlEditGuard.handleKeyDown(e, {
                submit: () => commitUrl(sku, platform, cell, draftVal, true),
                cancel: () => setEditing(null),
                busy: cellSaving,
              })}
              onBlur={() => !requireExplicitRetry.current && urlEditGuard.handleBlur(() => commitUrl(sku, platform, cell, draftVal))}
            />
          ) : (
            <div className="lpl-ops-url-wrap">
              {isNa ? (
                <span className="lpl-ops-pill lpl-ops-pill-muted">该渠道无售</span>
              ) : cell?.url ? (
                <ExtLink href={cell.url} className="lpl-ops-url-link" title={cell.url} ariaLabel={`打开 ${editorName}`}>
                  <ProductAddress url={cell.url} />
                </ExtLink>
              ) : (
                <span className="lpl-ops-url-empty" />
              )}
              {!readOnly && (
                <button
                  type="button"
                  data-testid={`pre-edit-url-${id}`}
                  className="lpl-ops-edit-pencil"
                  aria-label={`编辑 ${editorName}`}
                  title={`编辑 ${platform} 商品链接`}
                  onClick={() => startUrlEdit(sku, platform, cell)}
                >
                  <EditOutlined aria-hidden />
                </button>
              )}
            </div>
          )}
        </div>
      </td>
    );
  };

  const totalCols = 3 + indCols.length + platforms.length;
  const attrWidths = indCols.map(({ key }) => {
    if (key === 'c1' || (industry === '穿戴' && key === 'c3')) return 112;
    return key === 'c2' && industry === 'PC' ? 176 : 92;
  });
  const collectionWidth = platforms.length === 1 ? 158 : 244;
  const actionsWidth = addingPlat ? 188 : 108;
  const minWidth = 204 + attrWidths.reduce((sum, width) => sum + width, 0) + platforms.length * 176 + collectionWidth + actionsWidth;

  return (
    <div className="lpl-ops-sheet-card" data-testid="ops-pre-table-card">
      <div className="lpl-ops-sheet-scroll">
        <table className="lpl-ops-table lpl-ops-excel-table lpl-ops-matrix-table" data-testid="ops-pre-table" style={{ minWidth }}>
          <colgroup>
            <col style={{ width: 204 }} />
            {indCols.map((c, i) => <col key={c.key} style={{ width: attrWidths[i] }} />)}
            <col style={{ width: collectionWidth }} />
            {platforms.map((plat) => <col key={plat} />)}
            <col style={{ width: actionsWidth }} />
          </colgroup>
          <thead>
            <tr>
              <th className="lpl-ops-product-th">产品名称</th>
              {indCols.map((c) => (
                <th key={c.key} title={c.required ? undefined : `${c.label}（可选）`}>
                  {c.label}
                </th>
              ))}
              <th className="lpl-ops-collection-th">
                上周采集{collectionWeek && <span className="lpl-ops-week">{collectionWeek}</span>}
              </th>
              {platforms.map((plat) => (
                <th
                  key={plat}
                  className="lpl-ops-plat-col-th"
                  title={plat}
                  data-testid={`pre-col-platform-${plat}`}
                >
                  {plat}
                </th>
              ))}
              <th className="lpl-ops-add-plat-th lpl-ops-row-ops-th" aria-label="操作">
                {readOnly ? '操作' : addingPlat ? (
                    <div className="lpl-ops-add-plat-editor">
                      <input
                        ref={newPlatInputRef}
                        data-testid="ops-add-platform-input"
                        className="lpl-ops-inline-input"
                        style={{ minWidth: 96 }}
                        placeholder="平台名，回车"
                        disabled={addingPlatBusy}
                        value={newPlatName}
                        onChange={(e) => setNewPlatName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void submitNewPlatform();
                          if (e.key === 'Escape') {
                            e.stopPropagation();
                            setAddingPlat(false);
                            setNewPlatName('');
                          }
                        }}
                      />
                      <button
                        type="button"
                        data-testid="ops-add-platform-confirm"
                        className="lpl-ops-btn lpl-ops-btn-primary lpl-ops-btn-xs"
                        disabled={addingPlatBusy || !newPlatName.trim()}
                        onClick={() => void submitNewPlatform()}
                      >
                        确定
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      data-testid="ops-add-platform-trigger"
                      className="lpl-ops-add-plat-btn"
                      onClick={() => setAddingPlat(true)}
                    >
                      + 新增平台
                    </button>
                )}
              </th>
            </tr>
          </thead>
          {tree.length === 0 ? (
            <tbody>
              <tr>
                <td colSpan={totalCols} style={{ padding: 40, textAlign: 'center', color: 'var(--pl-mute)' }}>
                  当前筛选条件下暂无记录
                </td>
              </tr>
            </tbody>
          ) : (
            tree.map((b) => (
              <tbody key={b.brand}>
                <OpsBrandHeading section="pre" brand={b.brand} columns={totalCols} count={b.models.length} />
                {b.models.map((m) => {
                  const modelRowCount = m.items.length;
                  return m.items.map((sku, rIdx) => {
                    const showModelCell = rIdx === 0;
                    const isLastRowInModel = rIdx === modelRowCount - 1;
                    const isBusy = savingKey === sku.skuKey;

                    const rowClass = [
                      'lpl-excel-row',
                      isLastRowInModel ? 'lpl-model-group-end' : '',
                    ]
                      .filter(Boolean)
                      .join(' ');

                    return (
                      <tr
                        key={sku.skuKey}
                        className={rowClass}
                        data-testid={`pre-sku-${sku.skuKey}`}
                        style={{ opacity: isBusy ? 0.6 : 1 }}
                      >
                        {showModelCell && (
                          <td
                            rowSpan={modelRowCount}
                            className="lpl-merge-cell lpl-merge-model-cell"
                            data-testid={`pre-model-${m.model}`}
                          >
                            <div className="lpl-merge-model">
                              <span className="lpl-merge-model-name">{m.displayName || m.model}</span>
                              {!readOnly && (
                                <button
                                  type="button"
                                  className="lpl-merge-add-btn"
                                  title="新增规格"
                                  aria-label={`为 ${b.brand} ${m.model} 新增规格`}
                                  onClick={() => onOpenAddProduct(sku)}
                                >
                                  <PlusOutlined />
                                </button>
                              )}
                            </div>
                          </td>
                        )}

                        {indCols.map((col) => {
                          const isEd =
                            editing?.kind === 'attr' &&
                            editing.skuKey === sku.skuKey &&
                            editing.slot === col.key;
                          const val = sku[col.key] || '';
                          if (isEd) {
                            return (
                              <td key={col.key} className="lpl-ops-attr-cell">
                                <input
                                  ref={inputRef}
                                  className="lpl-ops-inline-input"
                                  aria-label={`${m.model} ${col.label}`}
                                  autoComplete="off"
                                  value={draftVal}
                                  disabled={cellSaving}
                                  aria-busy={cellSaving}
                                  placeholder={readOpsSpecInput(col, '').hint}
                                  onChange={(e) => setDraftVal(e.target.value)}
                                  onKeyDown={(e) => attrEditGuard.handleKeyDown(e, {
                                    busy: cellSaving,
                                    submit: () => commitAttr(sku, col, draftVal),
                                    cancel: () => setEditing(null),
                                  })}
                                  onBlur={() => !requireExplicitRetry.current && attrEditGuard.handleBlur(() => commitAttr(sku, col, draftVal))}
                                />
                              </td>
                            );
                          }
                          return (
                            <td
                              key={col.key}
                              className="lpl-ops-attr-cell"
                              title={val || col.label}
                              tabIndex={readOnly ? undefined : 0}
                              aria-label={`${m.model} ${col.label} ${val || '未填'}`}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') startAttrEdit(sku, col);
                              }}
                              onClick={() => startAttrEdit(sku, col)}
                            >
                              {val || ''}
                            </td>
                          );
                        })}

                        <td
                          className="lpl-ops-collection-cell"
                          data-testid={`pre-collection-cell-${sku.allRows.find((row) => row.rowId)?.rowId || sku.skuKey}`}
                        >
                          <CollectionResult sku={sku} platforms={platforms} week={collectionWeek} onJump={onJumpToPostHint} />
                        </td>

                        {platforms.map((plat) => renderChannel(sku, plat))}

                        <td className="lpl-ops-row-ops">
                          {!readOnly && (
                            <div className="lpl-ops-row-ops-inner">
                              <Dropdown
                                trigger={['click']}
                                placement="bottomRight"
                                menu={{
                                  items: [
                                    ...platforms.map((plat) => {
                                      const cell = sku.cellsByPlatform[plat] ?? null;
                                      const restore = cell?.salesStatus === '该渠道不售';
                                      return {
                                        key: plat,
                                        label: `${plat} ${restore ? '恢复在售' : '标记无售'}`,
                                        onClick: () => onToggleCellNa(sku, plat, cell),
                                      };
                                    }),
                                    { type: 'divider' },
                                    { key: 'remove-spec', label: '删除规格', danger: true, onClick: () => onDeleteSku(sku) },
                                  ],
                                }}
                              >
                                <button
                                  type="button"
                                  className="lpl-ops-row-op-btn lpl-ops-status-trigger"
                                  aria-label={`${sku.displayName} ${formatOpsSpec(industry, sku)} 平台状态操作`}
                                  disabled={isBusy}
                                >
                                  <MoreOutlined aria-hidden />
                                </button>
                              </Dropdown>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  });
                })}
              </tbody>
            ))
          )}
          {!readOnly && (
            <tfoot>
              <tr className="lpl-ops-add-row">
                <td colSpan={totalCols}>
                  <button
                    type="button"
                    className="lpl-ops-add-row-btn"
                    data-testid="ops-table-add-product-row"
                    onClick={() => onOpenAddProduct()}
                  >
                    + 新增产品
                  </button>
                </td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}
