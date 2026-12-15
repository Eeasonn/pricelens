// ============================================================
// 数据管理台 · 对比品牌顺序（单格标签拖拽交互 × 6 列归一化底表）：
// 后端「对比品牌配置」为 6 列（行ID, 国家编码, 产业, 排序, 品牌, 备注），
// 前端按「国家编码 × 产业」自动归并为「一国一产业一条规则」，在单格内以可拖拽/键盘调序
// 的品牌胶囊呈现（+ 品牌下拉添加、× 移除、备注整组同步），保存时自动拆分为多行
// upserts / deletes 写回 6 列底表并重打数据包。
//  · 不允许国家与产业同时无效；未填国家编码代表该产业默认顺位，供未单独配置国家沿用；
//  · 未列出的竞品品牌不会缺失：排在已配置品牌之后按首字母顺序排列；
// 决策见 .impeccable/surfaces/admin-brand-order.md。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Input, Select, Space, Table, Tooltip } from 'antd';
import { CloseOutlined, ExclamationCircleOutlined, HolderOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { dimProduct } from '../../data';
import { useConfigVersion } from '../../state/benchmark';
import { INDUSTRY_LABELS } from '../../dataModel/scope';
import type { Industry } from '../../dataModel/types';
import { downloadXlsx } from '../../dataModel/xlsx';
import {
  AdminApiError,
  apiErrorText,
  fetchAllRows,
  refreshNote,
  refreshPack,
  rowsToCsv,
  writeRows,
  type TableRow,
} from '../../data/adminApi';
import { registerLeaveGuard } from '../../state/PageContext';
import { isServiceMode, registerReloadDirtyCheck } from '../../data/serviceMode';
import { color, radius, space } from '../../theme/tokens';
import BrandDot, { brandLabelOf } from '../../components/BrandMark';
import {
  AdminFilterBar,
  AdminPageHeader,
  AdminProvider,
  DirtyBar,
  ReadOnlyEditCell,
  StatusTag,
  adminFont,
  countryNameOf,
  countryOptions,
  dirtyRowClass,
  errorRowClass,
  formatInt,
  localStamp,
  saveBlob,
} from './adminUi';
import TableQuickIO from './TableQuickIO';
import { ADMIN_INDUSTRIES, ADMIN_INDUSTRY_ENTRIES, DEFAULT_ADMIN_INDUSTRY } from './adminIndustries';

const SEP = '、';
const INDUSTRY_OPTIONS = ADMIN_INDUSTRIES.map((x) => ({ value: x, label: x }));
const BRAND_ORDER_COLUMNS = ['行ID', '国家编码', '产业', '排序', '品牌', '备注'];

const ReqStar = () => (
  <span aria-hidden style={{ color: color.error, marginLeft: 2 }}>
    *
  </span>
);

const rankNum = (v: unknown): number => {
  const n = Number(String(v ?? '').trim());
  return Number.isInteger(n) && n > 0 ? n : 999999;
};

const parseLegacyBrands = (v: unknown): string[] =>
  String(v ?? '')
    .split(/[、,，;；/|]+/)
    .map((x) => x.trim())
    .filter(Boolean);

const scopeKeyOf = (cc: string, ind: string): string => `${cc.trim()}\u001f${ind.trim()}`;

let tmpRuleSeq = 0;
const newRuleKey = (): string => `__new_rule_${++tmpRuleSeq}`;

interface BrandOrderRule {
  key: string;
  countryCode: string;
  industry: string;
  brands: string[];
  remark: string;
  sourceRows: TableRow[];
  isNew?: boolean;
}

function rulesEqual(a: BrandOrderRule, b: BrandOrderRule): boolean {
  return (
    a.countryCode === b.countryCode &&
    a.industry === b.industry &&
    a.remark === b.remark &&
    a.brands.length === b.brands.length &&
    a.brands.every((x, i) => x === b.brands[i])
  );
}

export interface BrandOrderPageProps {
  canEdit: boolean;
  scopeCountry?: string;
  scopeIndustry?: Industry;
  onScopeChange?: (patch: { countryCode?: string; industry?: Industry }) => void;
}

export default function BrandOrderPage({ canEdit, scopeCountry, scopeIndustry, onScopeChange }: BrandOrderPageProps) {
  void scopeCountry;
  const { message } = App.useApp();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [countryFilter, setCountryFilter] = useState<string>('__all');
  const [localIndustryFilter, setLocalIndustryFilter] = useState<string>(
    () => (scopeIndustry ? INDUSTRY_LABELS[scopeIndustry] ?? DEFAULT_ADMIN_INDUSTRY : DEFAULT_ADMIN_INDUSTRY),
  );
  useEffect(() => {
    if (!scopeIndustry) return;
    const nextZh = INDUSTRY_LABELS[scopeIndustry] ?? DEFAULT_ADMIN_INDUSTRY;
    setLocalIndustryFilter((prev) => (prev === nextZh ? prev : nextZh));
  }, [scopeIndustry]);
  const industryFilter = localIndustryFilter;
  const [searchQuery, setSearchQuery] = useState('');
  const [baseRules, setBaseRules] = useState<BrandOrderRule[]>([]);
  const [rules, setRules] = useState<BrandOrderRule[]>([]);
  const [deletedRules, setDeletedRules] = useState<BrandOrderRule[]>([]);
  const [ruleErrors, setRuleErrors] = useState<Map<string, string>>(new Map());
  const [dragState, setDragState] = useState<{ ruleKey: string; fromIdx: number; overIdx: number } | null>(null);
  const [treeBrands, setTreeBrands] = useState<ReadonlySet<string>>(() => new Set());
  const [treeBrandsByIndustry, setTreeBrandsByIndustry] = useState<ReadonlyMap<string, ReadonlySet<string>>>(() => new Map());
  const [treeBrandsUnscoped, setTreeBrandsUnscoped] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedRuleKeys, setSelectedRuleKeys] = useState<string[]>([]);

  const configVersion = useConfigVersion();
  const co = useMemo(() => new Map(countryOptions().map((o, i) => [o.value, i])), [configVersion]);
  const coRef = useRef(co);
  coRef.current = co;
  const reqIdRef = useRef(0);
  const conflictStaleRef = useRef(false);
  const focusTimerRef = useRef<number>(0);

  useEffect(
    () => () => {
      window.clearTimeout(focusTimerRef.current);
    },
    [],
  );

  const sortRulesWith = (list: BrandOrderRule[], orderMap: Map<string, number>): BrandOrderRule[] =>
    [...list].sort((a, b) => {
      const ca = a.countryCode ? orderMap.get(a.countryCode) ?? 1e9 : -1;
      const cb = b.countryCode ? orderMap.get(b.countryCode) ?? 1e9 : -1;
      if (ca !== cb) return ca - cb;
      const ia = ADMIN_INDUSTRIES.indexOf(a.industry);
      const ib = ADMIN_INDUSTRIES.indexOf(b.industry);
      return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib) || a.key.localeCompare(b.key);
    });

  const sortRules = useCallback((list: BrandOrderRule[]) => sortRulesWith(list, co), [co]);

  const groupRowsToRules = useCallback((rows: TableRow[]): BrandOrderRule[] => {
      const hasLegacyOnly =
        rows.length > 0 &&
        rows.every((r) => (r['品牌顺序'] ?? '').trim() !== '' && (r['品牌'] ?? '').trim() === '');
      if (hasLegacyOnly) {
        return sortRulesWith(
          rows.map((r, i) => {
            const cc = (r['国家编码'] ?? '').trim();
            const ind = (r['产业'] ?? '').trim() || DEFAULT_ADMIN_INDUSTRY;
            return {
              key: (r['行ID'] ?? '').trim() || `legacy:${i}:${scopeKeyOf(cc, ind)}`,
              countryCode: cc,
              industry: ind,
              brands: [...new Set(parseLegacyBrands(r['品牌顺序']))],
              remark: (r['备注'] ?? '').trim(),
              sourceRows: [r],
            };
          }),
          coRef.current,
        );
      }

      const byScope = new Map<string, TableRow[]>();
      for (const r of rows) {
        const cc = (r['国家编码'] ?? '').trim();
        const ind = (r['产业'] ?? '').trim() || DEFAULT_ADMIN_INDUSTRY;
        const sk = scopeKeyOf(cc, ind);
        const bucket = byScope.get(sk) ?? [];
        bucket.push(r);
        byScope.set(sk, bucket);
      }

      const out: BrandOrderRule[] = [];
      for (const [sk, group] of byScope.entries()) {
        const sorted = [...group].sort((a, b) => {
          const ra = rankNum(a['排序']);
          const rb = rankNum(b['排序']);
          if (ra !== rb) return ra - rb;
          return (a['品牌'] ?? '').localeCompare(b['品牌'] ?? '', 'en');
        });
        const cc = (sorted[0]?.['国家编码'] ?? '').trim();
        const ind = (sorted[0]?.['产业'] ?? '').trim() || DEFAULT_ADMIN_INDUSTRY;
        const brands: string[] = [];
        const seen = new Set<string>();
        for (const r of sorted) {
          const b = (r['品牌'] ?? '').trim();
          if (b && !seen.has(b)) {
            seen.add(b);
            brands.push(b);
          }
        }
        const remark = sorted.map((r) => (r['备注'] ?? '').trim()).find(Boolean) ?? '';
        out.push({
          key: `scope:${sk}`,
          countryCode: cc,
          industry: ind,
          brands,
          remark,
          sourceRows: sorted,
        });
      }
      return sortRulesWith(out, coRef.current);
  }, []);

  const load = useCallback(async () => {
    const seq = ++reqIdRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const [r, treeRes] = await Promise.all([
        fetchAllRows('对比品牌配置'),
        isServiceMode() ? fetchAllRows('产品树').catch(() => null) : Promise.resolve(null),
      ]);
      if (seq !== reqIdRef.current) return;
      if (treeRes?.rows) {
        const tb = new Set<string>();
        const byInd = new Map<string, Set<string>>();
        const unscoped = new Set<string>();
        for (const tr of treeRes.rows) {
          if ('型号' in tr) {
            const b = (tr['品牌'] ?? '').trim();
            if (!b) continue;
            tb.add(b);
            const ind = (tr['产业'] ?? '').trim();
            if (ind) {
              const set = byInd.get(ind) ?? new Set<string>();
              set.add(b);
              byInd.set(ind, set);
            } else {
              unscoped.add(b);
            }
          }
        }
        setTreeBrands(tb);
        setTreeBrandsByIndustry(byInd);
        setTreeBrandsUnscoped(unscoped);
      }
      const grouped = groupRowsToRules(r.rows);
      conflictStaleRef.current = false;
      setBaseRules(grouped);
      setRules(grouped);
      setDeletedRules([]);
      setRuleErrors(new Map());
      setSaveError(null);
    } catch (e) {
      if (seq !== reqIdRef.current) return;
      setLoadError(apiErrorText(e));
    } finally {
      if (seq === reqIdRef.current) setLoading(false);
    }
  }, [groupRowsToRules]);

  useEffect(() => {
    void load();
    return () => {
      reqIdRef.current += 1;
    };
  }, [load]);

  const baseByKey = useMemo(() => new Map(baseRules.map((r) => [r.key, r])), [baseRules]);
  const dirtyKeys = useMemo(() => {
    const set = new Set<string>();
    for (const r of rules) {
      const base = baseByKey.get(r.key);
      if (r.isNew || !base || !rulesEqual(r, base)) set.add(r.key);
    }
    return set;
  }, [rules, baseByKey]);

  const dirtyCount = dirtyKeys.size + deletedRules.length;
  const dirtyCountRef = useRef(dirtyCount);
  dirtyCountRef.current = dirtyCount;

  useEffect(() => {
    const unregisterLeave = registerLeaveGuard(
      () =>
        dirtyCountRef.current === 0 ||
        window.confirm(`有 ${dirtyCountRef.current} 处未保存的修改，离开后将丢失。确定离开？`),
    );
    const unregisterDirty = registerReloadDirtyCheck(() => dirtyCountRef.current > 0);
    const onUnload = (e: BeforeUnloadEvent): void => {
      if (dirtyCountRef.current > 0) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onUnload);
    return () => {
      unregisterLeave();
      unregisterDirty();
      window.removeEventListener('beforeunload', onUnload);
    };
  }, []);

  const countries = useMemo(() => countryOptions(), [configVersion]);

  /** 产品树 / 数据包中合法登记的品牌全集（不在其中的历史残留品牌在胶囊上标黄提示，方便移除后保存） */
  const brandCatalog = useMemo(() => {
    const set = new Set<string>();
    for (const p of dimProduct) {
      const b = (p.brand ?? '').trim();
      if (b) set.add(b);
    }
    for (const b of treeBrands) {
      if (b) set.add(b);
    }
    return set;
  }, [configVersion, treeBrands]);

  const ownBrands = useMemo(() => {
    void configVersion;
    const s = new Set<string>(['HUAWEI']);
    for (const p of dimProduct) {
      if (p.is_own && p.brand.trim()) s.add(p.brand.trim().toUpperCase());
    }
    return s;
  }, [configVersion]);

  /** 竞品品牌池（按对应产业优先，合并产品树新品牌并排除 HUAWEI / 主品牌，空则取全库竞品品牌；仅收录合法在库品牌） */
  const brandsForIndustry = useCallback(
    (ind: string): string[] => {
      const isCompetitor = (b: string): boolean => !ownBrands.has(b.trim().toUpperCase());
      const inInd = dimProduct
        .filter((p) => !p.is_own && (INDUSTRY_LABELS[p.industry] ?? p.industry) === ind)
        .map((p) => p.brand);
      const fromTreeInInd = [
        ...(treeBrandsByIndustry.get(ind) ?? []),
        ...treeBrandsUnscoped,
      ].filter(isCompetitor);
      const fromTreeAll = [...treeBrands].filter(isCompetitor);
      const fromRules = rules
        .filter((r) => r.industry === ind)
        .flatMap((r) => r.brands)
        .filter((b) => isCompetitor(b) && (brandCatalog.size === 0 || brandCatalog.has(b)));
      const basePool =
        inInd.length || fromTreeInInd.length
          ? [...inInd, ...fromTreeInInd]
          : [...dimProduct.filter((p) => !p.is_own).map((p) => p.brand), ...fromTreeAll];
      return [...new Set([...basePool, ...fromRules])].sort((a, b) => a.localeCompare(b, 'en'));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [configVersion, rules, brandCatalog, ownBrands, treeBrands, treeBrandsByIndustry, treeBrandsUnscoped],
  );

  const patchRule = (key: string, patch: Partial<BrandOrderRule>): void => {
    setSaveError(null);
    setRuleErrors((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Map(prev);
      next.delete(key);
      return next;
    });
    setRules((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };

  const focusExistingRule = (existing: BrandOrderRule): void => {
    if (searchQuery.trim()) setSearchQuery('');
    const scopeText = existing.countryCode ? countryNameOf(existing.countryCode) : '产业默认';
    message.info(`${scopeText} · ${existing.industry} 已存在品牌顺序规则，已定位到该行直接编辑`);
    window.clearTimeout(focusTimerRef.current);
    focusTimerRef.current = window.setTimeout(() => {
      const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(existing.key) : existing.key;
      const rowEl = document.querySelector<HTMLElement>(`tr[data-row-key="${escaped}"]`);
      rowEl?.scrollIntoView?.({ block: 'nearest' });
      const focusTarget = rowEl?.querySelector<HTMLElement>('[tabindex="0"], input, button') ?? rowEl;
      focusTarget?.focus?.();
    }, 0);
  };

  const addRule = (): void => {
    const nextIndustry = industryFilter || DEFAULT_ADMIN_INDUSTRY;
    setSaveError(null);
    if (countryFilter !== '__all') {
      const targetCc = countryFilter === '__wildcard' ? '' : countryFilter;
      const existing = rules.find((r) => r.countryCode === targetCc && r.industry === nextIndustry);
      if (existing) {
        focusExistingRule(existing);
        return;
      }
      setRules((prev) => [
        ...prev,
        {
          key: newRuleKey(),
          countryCode: targetCc,
          industry: nextIndustry,
          brands: [],
          remark: '',
          sourceRows: [],
          isNew: true,
        },
      ]);
      if (searchQuery.trim()) setSearchQuery('');
      return;
    }

    const usedCountries = new Set(rules.filter((r) => r.industry === nextIndustry).map((r) => r.countryCode));
    const candidateCountries = ['', ...countries.map((c) => c.value)];
    const availableCountry = candidateCountries.find((cc) => !usedCountries.has(cc));
    if (availableCountry === undefined) {
      const existing = rules.find((r) => r.industry === nextIndustry);
      if (existing) focusExistingRule(existing);
      return;
    }
    setRules((prev) => [
      ...prev,
      {
        key: newRuleKey(),
        countryCode: availableCountry,
        industry: nextIndustry,
        brands: [],
        remark: '',
        sourceRows: [],
        isNew: true,
      },
    ]);
    if (searchQuery.trim()) setSearchQuery('');
  };

  const removeRule = (rule: BrandOrderRule): void => {
    setSaveError(null);
    setRuleErrors((prev) => {
      if (!prev.has(rule.key)) return prev;
      const next = new Map(prev);
      next.delete(rule.key);
      return next;
    });
    setRules((prev) => prev.filter((r) => r.key !== rule.key));
    if (!rule.isNew && rule.sourceRows.length > 0) {
      setDeletedRules((prev) => [...prev, rule]);
    }
  };

  const discard = (): void => {
    setRules(baseRules);
    setDeletedRules([]);
    setRuleErrors(new Map());
    setSaveError(null);
    if (conflictStaleRef.current) {
      conflictStaleRef.current = false;
      void load();
    }
  };

  const confirmDiscardIfDirty = (): boolean => {
    if (dirtyCount === 0) return true;
    if (!window.confirm(`有 ${dirtyCount} 处未保存修改，切换将放弃未保存内容，确定切换？`)) return false;
    discard();
    return true;
  };

  const handleCountryFilterChange = (nextCc: string): void => {
    if (nextCc === countryFilter) return;
    if (!confirmDiscardIfDirty()) return;
    setCountryFilter(nextCc);
    if (nextCc !== '__all' && nextCc !== '__wildcard') {
      onScopeChange?.({ countryCode: nextCc });
    }
  };

  const handleIndustryFilterChange = (nextZh: string): void => {
    if (nextZh === localIndustryFilter) return;
    if (!confirmDiscardIfDirty()) return;
    setLocalIndustryFilter(nextZh);
    const entry = ADMIN_INDUSTRY_ENTRIES.find(([, label]) => label === nextZh);
    if (entry) onScopeChange?.({ industry: entry[0] });
  };

  const reorderBrand = (rule: BrandOrderRule, fromIdx: number, toIdx: number): void => {
    if (fromIdx === toIdx) return;
    if (fromIdx < 0 || toIdx < 0 || fromIdx >= rule.brands.length || toIdx >= rule.brands.length) return;
    const next = [...rule.brands];
    const [picked] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, picked);
    patchRule(rule.key, { brands: next });
  };

  const moveBrand = (rule: BrandOrderRule, idx: number, delta: -1 | 1): void => {
    const j = idx + delta;
    if (j < 0 || j >= rule.brands.length) return;
    const next = [...rule.brands];
    [next[idx], next[j]] = [next[j], next[idx]];
    patchRule(rule.key, { brands: next });
  };

  const onSave = async (): Promise<void> => {
    if (saving || dirtyCount === 0) return;

    const errs = new Map<string, string>();
    const seenScopes = new Map<string, string>();
    for (const r of rules) {
      if (!r.industry.trim()) {
        errs.set(r.key, '请选择产业');
        continue;
      }
      if (r.brands.length === 0) {
        errs.set(r.key, '每条规则至少保留 1 个品牌，不需要请点击右侧删除');
        continue;
      }
      const sk = scopeKeyOf(r.countryCode, r.industry);
      const firstKey = seenScopes.get(sk);
      if (firstKey) {
        const msg = `${r.countryCode ? countryNameOf(r.countryCode) : '产业默认'} · ${r.industry} 已存在重复规则`;
        errs.set(r.key, msg);
        if (!errs.has(firstKey)) errs.set(firstKey, msg);
      } else {
        seenScopes.set(sk, r.key);
      }
    }
    if (errs.size > 0) {
      setRuleErrors(errs);
      const firstMsg = errs.values().next().value ?? '请修正标红规则后重试';
      setSaveError(firstMsg);
      return;
    }

    const upserts: TableRow[] = [];
    const deletes: string[] = [];
    const lineRuleKeys: string[] = [];
    const rowIdToRuleKey = new Map<string, string>();

    for (const del of deletedRules) {
      for (const sr of del.sourceRows) {
        const rid = (sr['行ID'] ?? '').trim();
        if (rid) deletes.push(rid);
      }
    }

    for (const r of rules) {
      const base = baseByKey.get(r.key);
      if (!r.isNew && base && rulesEqual(r, base)) continue;

      const scopeMoved = !r.isNew && base && (r.countryCode !== base.countryCode || r.industry !== base.industry);
      if (scopeMoved && base) {
        for (const sr of base.sourceRows) {
          const rid = (sr['行ID'] ?? '').trim();
          if (rid) deletes.push(rid);
        }
      }

      const sourcePool = !scopeMoved && base ? [...base.sourceRows] : [];
      const usedSourceIds = new Set<string>();

      r.brands.forEach((brand, idx) => {
        const rankStr = String(idx + 1);
        const matched = sourcePool.find((sr) => (sr['品牌'] ?? '').trim() === brand && !usedSourceIds.has(sr['行ID'] ?? ''));
        const rid = (matched?.['行ID'] ?? '').trim();
        if (rid) usedSourceIds.add(rid);
        if (matched && (matched['排序'] ?? '').trim() === rankStr && (matched['备注'] ?? '').trim() === r.remark.trim()) {
          return;
        }
        upserts.push({
          ...(rid ? { 行ID: rid } : {}),
          国家编码: r.countryCode,
          产业: r.industry,
          排序: rankStr,
          品牌: brand,
          备注: r.remark,
        });
        lineRuleKeys.push(r.key);
        if (rid) rowIdToRuleKey.set(rid, r.key);
      });

      if (!scopeMoved && base) {
        for (const sr of base.sourceRows) {
          const rid = (sr['行ID'] ?? '').trim();
          if (rid && !usedSourceIds.has(rid)) deletes.push(rid);
        }
      }
    }

    const uniqDeletes = [...new Set(deletes)];
    if (upserts.length === 0 && uniqDeletes.length === 0) {
      await load();
      return;
    }

    setSaving(true);
    setSaveError(null);
    setRuleErrors(new Map());
    try {
      const out = await writeRows('对比品牌配置', upserts, uniqDeletes, `管理台-对比品牌配置（${dirtyCount} 处规则）`);
      const refreshed = await refreshPack();
      const tail = refreshed ? (refreshed.ok ? '；产品树、选品器与默认呈现的品牌顺位已刷新' : refreshNote(refreshed)) : '';
      const text = `已保存，备份编号 ${out.backupId ?? '—'}${tail}`;
      if (refreshed && !refreshed.ok) message.warning(text);
      else message.success(text);
      await load();
    } catch (e) {
      const errLike = e as { status?: number; code?: string } | null;
      if (errLike?.status === 409 || errLike?.code === 'version_conflict') {
        conflictStaleRef.current = true;
      }
      if (e instanceof AdminApiError && e.results.length) {
        const nextErrs = new Map<string, string>();
        for (const res of e.results) {
          if (res.status !== 'error') continue;
          const rk =
            (res.line != null && lineRuleKeys[res.line - 1]) ||
            (res.rowId && rowIdToRuleKey.get(res.rowId)) ||
            undefined;
          if (rk && res.reasons.length && !nextErrs.has(rk)) {
            nextErrs.set(rk, res.reasons.join('；'));
          }
        }
        setRuleErrors(nextErrs);
      }
      setSaveError(apiErrorText(e));
    } finally {
      setSaving(false);
    }
  };

  const onImported = async (): Promise<void> => {
    if (dirtyCount > 0 && !window.confirm(`有 ${dirtyCount} 处未保存的修改，导入刷新后将丢失。确定刷新？`)) return;
    await load();
  };

  const shownRules = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = rules.filter((r) => {
      if (r.isNew || dirtyKeys.has(r.key) || ruleErrors.has(r.key)) return true;
      if (countryFilter === '__wildcard' && r.countryCode !== '') return false;
      if (countryFilter !== '__all' && countryFilter !== '__wildcard' && r.countryCode !== countryFilter) return false;
      if (industryFilter && r.industry !== industryFilter) return false;
      if (!q) return true;
      const ccName = r.countryCode ? countryNameOf(r.countryCode) : '产业默认';
      const brandsText = r.brands.map((b) => `${b} ${brandLabelOf(b)}`).join(' ');
      return (
        ccName.toLowerCase().includes(q) ||
        r.countryCode.toLowerCase().includes(q) ||
        r.industry.toLowerCase().includes(q) ||
        brandsText.toLowerCase().includes(q) ||
        r.remark.toLowerCase().includes(q)
      );
    });
    return sortRules(filtered);
  }, [rules, dirtyKeys, ruleErrors, countryFilter, industryFilter, searchQuery, sortRules]);

  const exportFilteredRules = useCallback(
    (format: 'xlsx' | 'csv'): void => {
      const flatRows: TableRow[] = [];
      for (const r of shownRules) {
        if (r.isNew && r.brands.length === 0) continue;
        const usedIds = new Set<string>();
        r.brands.forEach((b, idx) => {
          const matched = r.sourceRows.find((sr) => (sr['品牌'] ?? '').trim() === b && !usedIds.has(sr['行ID'] ?? ''));
          const rid = (matched?.['行ID'] ?? '').trim();
          if (rid) usedIds.add(rid);
          flatRows.push({
            行ID: rid,
            国家编码: r.countryCode,
            产业: r.industry,
            排序: String(idx + 1),
            品牌: b,
            备注: r.remark,
          });
        });
      }
      const stamp = localStamp().slice(0, 10);
      const baseName = `对比品牌配置-筛选-${stamp}`;
      if (format === 'xlsx') {
        downloadXlsx(
          [{ name: '对比品牌配置', rows: [BRAND_ORDER_COLUMNS, ...flatRows.map((row) => BRAND_ORDER_COLUMNS.map((c) => row[c] ?? ''))] }],
          `${baseName}.xlsx`,
        );
      } else {
        saveBlob(rowsToCsv(BRAND_ORDER_COLUMNS, flatRows, { excelSafe: true }), `${baseName}.csv`);
      }
    },
    [shownRules],
  );

  const activePool = useMemo(() => brandsForIndustry(industryFilter), [brandsForIndustry, industryFilter]);

  /** 当前筛出范围的生效顺序预览：国家+产业优先，否则沿用产业默认，未配置品牌按首字母跟在后面 */
  const effectivePreview = useMemo(() => {
    const targetCc = countryFilter === '__all' || countryFilter === '__wildcard' ? '' : countryFilter;
    const inInd = rules.filter((r) => r.industry === industryFilter && r.brands.length > 0);
    const ccRule = targetCc ? inInd.find((r) => r.countryCode === targetCc) : undefined;
    const indRule = inInd.find((r) => r.countryCode === '');
    const fallbackUsed = Boolean(targetCc && !ccRule);
    const configured = (ccRule ?? indRule)?.brands ?? [];
    const configuredSet = new Set(configured);
    const trailingAlpha = activePool.filter((b) => !configuredSet.has(b)).sort((a, b) => a.localeCompare(b, 'en'));
    return { targetCc, fallbackUsed, configured, trailingAlpha };
  }, [rules, countryFilter, industryFilter, activePool]);

  const statusOf = (r: BrandOrderRule) => {
    const err = ruleErrors.get(r.key);
    if (err) return <Tooltip title={err}><StatusTag tone="error">错误</StatusTag></Tooltip>;
    if (r.isNew) return <StatusTag tone="new">新增</StatusTag>;
    if (dirtyKeys.has(r.key)) return <StatusTag tone="dirty">未保存</StatusTag>;
    return null;
  };

  const showStatusCol = dirtyCount > 0 || ruleErrors.size > 0;

  useEffect(() => {
    const valid = new Set(shownRules.map((r) => r.key));
    setSelectedRuleKeys((prev) => prev.filter((k) => valid.has(k)));
  }, [shownRules]);

  const orphanRuleMatches = useMemo(() => {
    if (brandCatalog.size === 0) return [];
    return shownRules.filter((r) => r.brands.some((b) => !brandCatalog.has(b)));
  }, [shownRules, brandCatalog]);

  const removeSelectedRules = (): void => {
    if (!selectedRuleKeys.length) return;
    const keySet = new Set(selectedRuleKeys);
    const toRemove = rules.filter((r) => keySet.has(r.key));
    if (!toRemove.length) return;
    setRules((prev) => prev.filter((r) => !keySet.has(r.key)));
    const savedOnes = toRemove.filter((r) => !r.isNew && r.sourceRows.length > 0);
    if (savedOnes.length) {
      setDeletedRules((prev) => [...prev, ...savedOnes]);
    }
    setRuleErrors((prev) => {
      const next = new Map(prev);
      for (const k of keySet) next.delete(k);
      return next;
    });
    setSelectedRuleKeys([]);
    message.success(`已暂存删除 ${toRemove.length} 条品牌顺位规则，点击上方「保存」生效`);
  };

  const cleanAllOrphanBrands = (): void => {
    if (!orphanRuleMatches.length) return;
    const targetKeys = new Set(orphanRuleMatches.map((r) => r.key));
    let removedCount = 0;
    setRules((prev) =>
      prev.map((r) => {
        if (!targetKeys.has(r.key)) return r;
        const kept = r.brands.filter((b) => brandCatalog.has(b));
        removedCount += r.brands.length - kept.length;
        return { ...r, brands: kept };
      }),
    );
    message.success(`已批量清理 ${orphanRuleMatches.length} 条规则中 ${removedCount} 个失效品牌，点击上方「保存」生效`);
  };

  const orderCell = (r: BrandOrderRule) => {
    if (!canEdit) {
      return r.brands.length ? r.brands.map((b) => brandLabelOf(b)).join(SEP) : '（空）';
    }
    const pool = brandsForIndustry(r.industry);
    const unselected = [...new Set(pool)].filter((b) => !r.brands.includes(b));
    return (
      <div
        role="list"
        style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: space.xs }}
        onDragOver={(e) => {
          if (dragState?.ruleKey !== r.key) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
        }}
        onDrop={(e) => {
          if (dragState?.ruleKey !== r.key) return;
          e.preventDefault();
          reorderBrand(r, dragState.fromIdx, dragState.overIdx);
          setDragState(null);
        }}
      >
        {r.brands.map((b, i) => {
          const isOver = dragState?.ruleKey === r.key && dragState.overIdx === i && dragState.fromIdx !== i;
          const isOrphan = brandCatalog.size > 0 && !brandCatalog.has(b);
          const orphanTip = '该品牌已不在产品树中，点击 × 移除后可正常保存';
          const chip = (
            <span
              key={b}
              className={`lpl-brand-chip${isOver ? ' is-drag-over' : ''}`}
              data-testid={isOrphan ? `brand-chip-orphan-${b}` : undefined}
              data-orphan={isOrphan ? 'true' : undefined}
              style={
                isOrphan
                  ? {
                      borderColor: color.warning,
                      background: color.warningSoft,
                      color: color.warningInk,
                    }
                  : undefined
              }
              draggable
              tabIndex={0}
              role="listitem"
              aria-label={`${brandLabelOf(b)}${isOrphan ? `（${orphanTip}）` : ''}，拖动或按左右方向键调序`}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', String(i));
                setDragState({ ruleKey: r.key, fromIdx: i, overIdx: i });
              }}
              onDragOver={(e) => {
                if (dragState?.ruleKey !== r.key) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (dragState.overIdx !== i) setDragState({ ...dragState, overIdx: i });
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (dragState?.ruleKey === r.key) reorderBrand(r, dragState.fromIdx, i);
                setDragState(null);
              }}
              onDragEnd={() => setDragState(null)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  moveBrand(r, i, -1);
                } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                  e.preventDefault();
                  moveBrand(r, i, 1);
                }
              }}
            >
              <HolderOutlined aria-hidden style={{ fontSize: 10, color: isOrphan ? color.warningInk : color.mute }} />
              {isOrphan ? (
                <ExclamationCircleOutlined aria-hidden style={{ fontSize: 11, color: color.warningInk }} />
              ) : (
                <BrandDot brand={b} />
              )}
              <span title={isOrphan ? `${b} · ${orphanTip}` : b}>{brandLabelOf(b)}</span>
              <button
                type="button"
                className="lpl-brand-chip-del"
                aria-label={`移除 ${brandLabelOf(b)}`}
                onClick={(e) => {
                  e.stopPropagation();
                  patchRule(r.key, { brands: r.brands.filter((x) => x !== b) });
                }}
              >
                <CloseOutlined />
              </button>
            </span>
          );
          return isOrphan ? (
            <Tooltip key={b} title={orphanTip}>
              {chip}
            </Tooltip>
          ) : (
            chip
          );
        })}
        <Select
          size="small"
          value={null}
          placeholder="+ 品牌"
          aria-label="添加品牌"
          showSearch
          optionFilterProp="label"
          options={unselected.map((b) => ({ value: b, label: brandLabelOf(b), title: b }))}
          onChange={(b: string) => patchRule(r.key, { brands: [...r.brands, b] })}
          style={{ width: 108 }}
          popupMatchSelectWidth={false}
        />
        {r.brands.length === 0 && (() => {
          const indDefault = r.countryCode
            ? rules.find((x) => x.key !== r.key && x.countryCode === '' && x.industry === r.industry && x.brands.length > 0)
            : undefined;
          const fillBrands = indDefault
            ? indDefault.brands.filter((b) => brandCatalog.size === 0 || brandCatalog.has(b))
            : pool;
          if (!fillBrands.length) return null;
          return (
            <Button
              size="small"
              type="link"
              data-testid="brand-order-fill-default"
              style={{ padding: '0 4px', height: 22, fontSize: adminFont.note }}
              onClick={() => patchRule(r.key, { brands: [...fillBrands] })}
            >
              {indDefault ? '按产业默认填充' : '一键填充产业品牌'}
            </Button>
          );
        })()}
      </div>
    );
  };

  return (
    <AdminProvider>
      <div className="lpl-admin-page" data-testid="brand-order-page">
        <AdminPageHeader
          title="对比品牌顺序"
          meta={`共 ${formatInt(shownRules.length)} / ${formatInt(rules.length)} 条规则（${industryFilter}）`}
          extra={
            <Space size={space.xs} wrap>
              {canEdit && selectedRuleKeys.length > 0 && (
                <Button
                  size="small"
                  danger
                  data-testid="brand-order-batch-del-btn"
                  onClick={removeSelectedRules}
                >
                  批量删除（{formatInt(selectedRuleKeys.length)}）
                </Button>
              )}
              {canEdit && orphanRuleMatches.length > 0 && (
                <Button
                  size="small"
                  data-testid="brand-order-clean-orphans-btn"
                  onClick={cleanAllOrphanBrands}
                >
                  一键清理失效品牌（{formatInt(orphanRuleMatches.length)}）
                </Button>
              )}
              {canEdit && (
                <Button size="small" type="primary" icon={<PlusOutlined />} onClick={addRule} data-testid="brand-order-add-btn">
                  新增规则
                </Button>
              )}
              <TableQuickIO
                table="对比品牌配置"
                canEdit={canEdit}
                filteredQuery={{
                  filters: {
                    ...(countryFilter !== '__all' && countryFilter !== '__wildcard' ? { 国家编码: countryFilter } : {}),
                    ...(industryFilter ? { 产业: industryFilter } : {}),
                  },
                  q: searchQuery.trim() || undefined,
                }}
                onExportFiltered={exportFilteredRules}
                unsavedCount={dirtyCount}
                onImported={onImported}
              />
            </Space>
          }
        />

        <AdminFilterBar>
          <Select
            size="small"
            popupMatchSelectWidth={false}
            aria-label="按国家筛选"
            value={countryFilter}
            onChange={handleCountryFilterChange}
            style={{ width: 206 }}
            showSearch
            optionFilterProp="label"
            options={[
              { value: '__all', label: '全部国家（含产业默认）' },
              { value: '__wildcard', label: '仅产业默认（不带国家）' },
              ...countries,
            ]}
          />
          <Select
            size="small"
            popupMatchSelectWidth={false}
            aria-label="按产业筛选"
            value={industryFilter}
            onChange={handleIndustryFilterChange}
            style={{ width: 96 }}
            options={INDUSTRY_OPTIONS}
          />
          <Input
            allowClear
            size="small"
            aria-label="搜索品牌顺序规则"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder="搜索国家 / 品牌 / 备注"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ width: 204 }}
          />
        </AdminFilterBar>

        <div className="lpl-admin-content-pad">
          {canEdit && <DirtyBar count={dirtyCount} saving={saving} onSave={() => void onSave()} onDiscard={discard} />}
          {saveError && <Alert type="error" showIcon message={saveError} style={{ marginBottom: space.md }} />}
          {loadError && <Alert type="error" showIcon message={`对比品牌配置读取失败：${loadError}`} style={{ marginBottom: space.md }} />}

          <div
            data-testid="brand-order-effective-preview"
            style={{
              marginBottom: space.md,
              padding: `${space.xs + 2}px ${space.md}px`,
              background: color.canvasSoft,
              border: `1px solid ${color.hairline}`,
              borderRadius: radius.control,
              fontSize: adminFont.note,
              color: color.body,
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: space.sm,
            }}
          >
            <span style={{ fontWeight: 600, color: color.ink }}>
              {effectivePreview.targetCc
                ? `${countryNameOf(effectivePreview.targetCc)} · ${industryFilter} 生效顺序${effectivePreview.fallbackUsed ? '（沿用产业默认）' : ''}`
                : `产业默认 · ${industryFilter} 生效顺序`}
              ：
            </span>
            <span>
              {effectivePreview.configured.length > 0
                ? effectivePreview.configured.map((b, i) => `${i + 1}. ${brandLabelOf(b)}`).join(' · ')
                : '暂未配置优先品牌'}
            </span>
            {effectivePreview.trailingAlpha.length > 0 && (
              <span style={{ color: color.mute }}>
                → 未配置按首字母：{effectivePreview.trailingAlpha.map((b) => brandLabelOf(b)).join(' · ')}
              </span>
            )}
          </div>

          <Table<BrandOrderRule>
            className="lpl-admin-table"
            size="small"
            tableLayout="fixed"
            loading={loading}
            rowKey={(r) => r.key}
            dataSource={shownRules}
            rowSelection={
              canEdit
                ? {
                    selectedRowKeys: selectedRuleKeys,
                    onChange: (keys) => setSelectedRuleKeys(keys.map(String)),
                  }
                : undefined
            }
            pagination={false}
            rowClassName={(r) => (ruleErrors.has(r.key) ? errorRowClass : dirtyKeys.has(r.key) ? dirtyRowClass : '')}
            locale={{ emptyText: '该范围尚无配置：所有竞品品牌按首字母顺序排列' }}
            columns={[
              {
                title: (
                  <span>
                    国家<span style={{ fontWeight: 400, color: color.mute }}>（选填，留空=产业默认）</span>
                  </span>
                ),
                dataIndex: 'countryCode',
                width: 212,
                render: (v: string, r) =>
                  canEdit ? (
                    <Select
                      size="small"
                      value={v}
                      options={[{ value: '', label: '产业默认（不带国家）' }, ...countries]}
                      onChange={(cc) => patchRule(r.key, { countryCode: cc })}
                      style={{ width: 196 }}
                      aria-label="国家"
                      popupMatchSelectWidth={false}
                      showSearch
                      optionFilterProp="label"
                    />
                  ) : (
                    v ? countryNameOf(v) : '产业默认（不带国家）'
                  ),
              },
              {
                title: (
                  <>
                    产业<ReqStar />
                  </>
                ),
                dataIndex: 'industry',
                width: 96,
                render: (v: string, r) =>
                  canEdit ? (
                    <Select
                      size="small"
                      value={v || industryFilter}
                      options={INDUSTRY_OPTIONS}
                      onChange={(ind) => patchRule(r.key, { industry: ind })}
                      style={{ width: 82 }}
                      aria-label="产业"
                      popupMatchSelectWidth={false}
                    />
                  ) : (
                    v || '—'
                  ),
              },
              {
                title: (
                  <span>
                    品牌顺序<ReqStar />
                    <span style={{ fontWeight: 400, color: color.mute }}>（至少 1 项）</span>
                  </span>
                ),
                dataIndex: 'brands',
                render: (_: unknown, r) => orderCell(r),
              },
              {
                title: '备注（选填）',
                dataIndex: 'remark',
                width: 180,
                ellipsis: { showTitle: true },
                render: (v: string, r) => (
                  <ReadOnlyEditCell
                    value={v ?? ''}
                    canEdit={canEdit}
                    ariaLabel="备注"
                    placeholder="选填备注"
                    emptyText="—"
                    initialEditing={!!r.isNew}
                    onChange={(next) => patchRule(r.key, { remark: next })}
                  />
                ),
              },
              ...(showStatusCol ? [{ title: '状态', key: 'st', width: 76, render: (_: unknown, r: BrandOrderRule) => statusOf(r) }] : []),
              ...(canEdit
                ? [
                    {
                      title: '操作',
                      key: 'op',
                      width: 56,
                      render: (_: unknown, r: BrandOrderRule) => (
                        <Button
                          size="small"
                          type="text"
                          className="lpl-admin-quiet-danger"
                          icon={<CloseOutlined />}
                          aria-label="删除"
                          onClick={() => removeRule(r)}
                        />
                      ),
                    },
                  ]
                : []),
            ]}
          />
        </div>
      </div>
    </AdminProvider>
  );
}
