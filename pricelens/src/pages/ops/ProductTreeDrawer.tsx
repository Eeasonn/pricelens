import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Drawer } from 'antd';
import { useOpsDraftGuard } from './usePostDrafts';
import { DownOutlined, PlusOutlined, RightOutlined, SearchOutlined } from '@ant-design/icons';
import { skuKeyOf, type OpsMatrixSkuRow } from './PreLinksTreeTable';
import { brandColorOf } from '../../theme/tokens';
import type { OpsPublicTreeModel } from './opsApi';
import {
  OPS_INDUSTRY_COLUMNS,
  formatOpsSpec,
  readOpsSpecInput,
  groupRowsByBrandModel,
  type ConfigSlotKey,
  type OpsIndustry,
} from './opsConfig';

export interface ProductTreeDrawerProps {
  open: boolean;
  dataReady?: boolean;
  initialProduct?: OpsMatrixSkuRow;
  existingSkus?: readonly OpsMatrixSkuRow[];
  cc: string;
  countryName: string;
  industry: OpsIndustry;
  publicTree: readonly OpsPublicTreeModel[];
  busy: boolean;
  onClose: () => void;
  onAddFromTree: (payload: {
    brand: string;
    series: string;
    model: string;
    slots: Record<ConfigSlotKey, string>;
    addToTreeIfNewGranularity: boolean;
  }) => Promise<void>;
  onCreateProduct: (payload: {
    brand: string;
    model: string;
    slots: Record<ConfigSlotKey, string>;
  }) => Promise<void>;
}

const EMPTY_SLOTS: Record<ConfigSlotKey, string> = { c1: '', c2: '', c3: '', c4: '', c5: '' };

type Slots = Record<ConfigSlotKey, string>;
type Product = Pick<OpsPublicTreeModel, 'brand' | 'model' | 'series' | 'displayName'>;
type Draft = { product?: Product; slots: Slots; brand: string; model: string };

function Branch({ title, meta, expanded, children }: {
  title: ReactNode;
  meta: string;
  expanded: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(expanded);
  return (
    <li>
      <button type="button" className="lpl-ops-node" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <DownOutlined aria-hidden /> : <RightOutlined aria-hidden />}
        {title}{' '}
        <span className="lpl-ops-meta">{meta}</span>
      </button>
      {open && <ul>{children}</ul>}
    </li>
  );
}

function specDraft(product: Product, slots: Slots = EMPTY_SLOTS): Draft {
  return { product, slots, brand: product.brand, model: product.model };
}

export default function ProductTreeDrawer({
  open,
  dataReady = true,
  initialProduct,
  existingSkus = [],
  cc,
  countryName,
  industry,
  publicTree,
  busy,
  onClose,
  onAddFromTree,
  onCreateProduct,
}: ProductTreeDrawerProps) {
  const columns = OPS_INDUSTRY_COLUMNS[industry];
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const editing = !!draft;
  const [touched, setTouched] = useState(false);
  useOpsDraftGuard(open && editing && touched);
  const scope = `${cc}|${industry}`;
  useEffect(() => {
    if (!open) return;
    setTouched(false);
    setSearch(initialProduct?.model ?? '');
    setDraft(initialProduct ? specDraft(initialProduct) : null);
  }, [open, scope, initialProduct]);

  useEffect(() => {
    if (!open || !dataReady) return;
    const target = editing ? formRef.current?.querySelector('input') : searchRef.current;
    target?.focus();
  }, [open, dataReady, editing]);

  const existing = useMemo(() => new Set(existingSkus.map((row) => row.skuKey)), [existingSkus]);
  const query = search.trim().toLowerCase();
  const tree = useMemo(() => {
    const terms = query.split(/\s+/);
    return groupRowsByBrandModel(publicTree.filter((item) => {
      const name = `${item.brand} ${item.model} ${item.displayName}`.toLowerCase();
      return terms.every((term) => name.includes(term));
    }));
  }, [publicTree, query]);

  const startNewModel = () => setDraft({ brand: 'HUAWEI', model: search.trim(), slots: EMPTY_SLOTS });
  const incomplete = (slots: Slots) => columns.some((col) => col.required && !slots[col.key]?.trim());
  const slots = { ...EMPTY_SLOTS };
  const fields = columns.map((col) => {
    const field = readOpsSpecInput(col, draft?.slots[col.key] ?? '');
    slots[col.key] = field.value;
    return { col, ...field };
  });
  const invalid = fields.some((field) => field.error);
  const typed = draft?.model.trim().toLowerCase() ?? '';
  const typedBrand = draft?.brand.trim().toLowerCase() ?? '';
  const match = publicTree.find((m) => m.brand.toLowerCase() === typedBrand && m.model.toLowerCase() === typed)
    ?? publicTree.find((m) => m.brand.toLowerCase() === typedBrand && !!typed && m.displayName?.toLowerCase() === typed);
  const duplicate = draft && existing.has(skuKeyOf({ brand: match?.brand ?? draft.brand, model: match?.model ?? draft.model, ...slots }));

  const submit = () => {
    if (!draft || busy || duplicate || invalid) return;
    const brand = publicTree.find((m) => m.brand.toLowerCase() === draft.brand.trim().toLowerCase())?.brand ?? draft.brand.trim();
    const model = draft.model.trim();
    if (!brand || !model) return;
    if (!match && !draft.product) {
      void onCreateProduct({ brand, model, slots });
      return;
    }
    const known = match?.configs.some((cfg) =>
      skuKeyOf({ brand, model, ...cfg }) === skuKeyOf({ brand, model, ...slots }),
    );
    void onAddFromTree({
      brand: match?.brand ?? brand,
      series: match?.series || draft.product?.series || '',
      model: match?.model ?? model,
      slots,
      addToTreeIfNewGranularity: !known,
    });
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={440}
      destroyOnHidden
      rootClassName="lpl-ops-drawer"
      title={
        <div className="lpl-ops-drawer-title">
          {draft?.product ? '新增规格' : draft ? '新建产品' : '新增产品'}
          <span className="lpl-ops-meta">{countryName} · {industry}</span>
        </div>
      }
      styles={{ body: { padding: 16, display: 'flex', flexDirection: 'column', gap: 12 } }}
      footer={dataReady && (
        <div className="lpl-ops-drawer-footer">
          {draft ? (
            <>
              <button type="button" className="lpl-ops-btn-link" onClick={() => { setTouched(false); setDraft(null); }} disabled={busy}>
                返回产品树
              </button>
              <button
                type="submit"
                form="ops-product-form"
                className="lpl-ops-btn lpl-ops-btn-primary"
                data-testid="ops-create-product-submit"
                disabled={busy || !!duplicate || !draft.brand.trim() || !draft.model.trim() || invalid}
              >
                {duplicate ? '已在清单中' : '确认加入清单'}
              </button>
            </>
          ) : (
            <>
              {tree.length > 0 && (
                <button type="button" className="lpl-ops-btn-link" data-testid="ops-drawer-switch-create" onClick={startNewModel}>
                  <PlusOutlined aria-hidden /> 新建产品
                </button>
              )}
              <button type="button" className="lpl-ops-btn" onClick={onClose}>完成</button>
            </>
          )}
        </div>
      )}
    >
      {!dataReady ? (
        <div role="status" className="lpl-ops-meta">正在加载 {countryName} / {industry} 公共产品树…</div>
      ) : draft ? (
        <form
          ref={formRef}
          id="ops-product-form"
          autoComplete="off"
          className="lpl-ops-product-form"
          onChangeCapture={() => setTouched(true)}
          onSubmit={(e) => { e.preventDefault(); submit(); }}
        >
          {draft.product ? (
            <strong>{draft.brand} · {draft.product.displayName || draft.model}</strong>
          ) : (
            <>
              <label>
                品牌
                <input
                  required
                  data-testid="ops-create-brand"
                  className="lpl-ops-input"
                  value={draft.brand}
                  onFocus={(e) => e.target.select()}
                  onChange={(e) => setDraft({ ...draft, brand: e.target.value })}
                />
              </label>
              <label>
                产品名称
                <input
                  required
                  data-testid="ops-create-model"
                  className="lpl-ops-input"
                  value={draft.model}
                  onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                />
              </label>
            </>
          )}
          {fields.map(({ col, hint, error, value }) => (
            <label key={col.key}>
              {col.label}{!col.required && '（可选）'}
              <input
                className="lpl-ops-input"
                data-testid={`ops-create-${col.key}`}
                required={col.required}
                placeholder={hint}
                autoComplete="off"
                aria-invalid={!!error && !!draft.slots[col.key].trim()}
                aria-describedby={error && draft.slots[col.key].trim() ? `ops-error-${col.key}` : undefined}
                value={draft.slots[col.key]}
                onChange={(e) => setDraft({ ...draft, slots: { ...draft.slots, [col.key]: e.target.value } })}
                onBlur={() => {
                  if (!error && value !== draft.slots[col.key]) {
                    setDraft({ ...draft, slots: { ...draft.slots, [col.key]: value } });
                  }
                }}
              />
              {error && !!draft.slots[col.key].trim() && (
                <span className="lpl-ops-field-error" id={`ops-error-${col.key}`}>{error}</span>
              )}
            </label>
          ))}
          <span className="lpl-ops-meta">新产品和新规格将同步至公共产品树。</span>
        </form>
      ) : (
        <>
          <label className="lpl-ops-tree-search">
            <SearchOutlined aria-hidden />
            <input
              ref={searchRef}
              data-testid="ops-drawer-search"
              className="lpl-ops-input"
              type="search"
              aria-label="搜索品牌或型号"
              placeholder="搜索品牌或型号"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          {tree.length === 0 ? (
            <div className="lpl-ops-no-match">
              <span>公共产品树中没有匹配的产品</span>
              <button
                type="button"
                className="lpl-ops-btn-link"
                data-testid="ops-drawer-empty-create"
                onClick={startNewModel}
              >
                {query ? `新建「${search.trim()}」` : '新建产品'}
              </button>
            </div>
          ) : (
            <ul key={query} className="lpl-ops-tree" data-testid="ops-product-tree" aria-label="公共产品树">
              {tree.map((group) => (
                <Branch
                  key={group.brand}
                  expanded={!!query || tree.length === 1}
                  title={<><span className="lpl-tree-dot" style={{ background: brandColorOf(group.brand) }} />{group.brand}</>}
                  meta={`${group.models.length} 款`}
                >
                  {group.models.map(({ items: [m] }) => (
                    <Branch
                      key={m.model}
                      expanded={group.models.length === 1 || (!!query && group.models.length <= 5)}
                      title={<span>{m.displayName || m.model}</span>}
                      meta={`${m.configs.length} 个规格`}
                    >
                      {m.configs.map((slots) => {
                        const key = skuKeyOf({ brand: m.brand, model: m.model, ...slots });
                        const added = existing.has(key);
                        const label = formatOpsSpec(industry, slots);
                        const needsInput = incomplete(slots);
                        const action = added ? '已加入' : needsInput ? '补充规格' : '加入';
                        return (
                          <li key={key}>
                            <button
                              type="button"
                              className="lpl-ops-spec"
                              aria-label={`${label} ${action}`}
                              disabled={busy || added}
                              onClick={() => {
                                if (needsInput) setDraft(specDraft(m, slots));
                                else void onAddFromTree({
                                  brand: m.brand, series: m.series, model: m.model, slots,
                                  addToTreeIfNewGranularity: false,
                                });
                              }}
                            >
                              <span>{label}</span>
                              <span>{action}</span>
                            </button>
                          </li>
                        );
                      })}
                      <li>
                        <button type="button" className="lpl-ops-new-spec" onClick={() => setDraft(specDraft(m))}>
                          <PlusOutlined aria-hidden /> 新增规格
                        </button>
                      </li>
                    </Branch>
                  ))}
                </Branch>
              ))}
            </ul>
          )}
        </>
      )}
    </Drawer>
  );
}
