// ============================================================
// 数据管理台（2026-12-02 合并重做）：页头下一条二级导航（墨色文字 + 2px 墨色下划线，
// DESIGN.md 记录的例外）——产品树 · 竞品对标 · 大促档期 · 对比品牌顺序 · 价格明细 · 备份恢复。
// 价格明细 = 合并页（价格主表浏览编辑 + 导入导出 + 智能异常处理 + 补采任务）；
// 其他表的导入导出收进合并页「其他表导入导出」弹层。旧链接 ?s=io / ?s=clean 落到合并页。
// 支持 ?p=config&s=<key> 直达分区（「编辑对标」等链接的落点；切换分区时同步写回 ?s=）。
// 只对 admin 可见（页头入口已按角色隐藏；这里再兜一次底）。静态模式只读：顶部中性说明，
// 所有编辑 / 导入 / 恢复入口隐藏。数据访问统一走 data/adminApi.ts。
// 2026-12-02（第六轮①，Eason）：lazy 换成 lazyAdmin——旧标签页拉新构建已换 hash 的
// chunk 失败时自动整页刷新自愈（sessionStorage 守卫 10 秒最多一次），不再「必须手动刷新」。
// ============================================================
import { Suspense, useState } from 'react';
import { ConfigProvider, Spin } from 'antd';
import PageHeader from '../components/PageHeader';
import { canAccessAdmin, canEditConfig, isStaticReadOnly, useRole } from '../access/role';
import { color, space } from '../theme/tokens';
import { StaticNotice } from './admin/adminUi';
import { lazyAdmin } from './admin/adminChunks';
import type { PriceFilters } from './admin/PriceDetailPage';
import { confirmLeave } from '../state/PageContext';
import { writeUrlPatch } from '../state/urlSync';

const ProductTreePage = lazyAdmin(() => import('./admin/ProductTreePage'));
const BenchmarkPage = lazyAdmin(() => import('./admin/BenchmarkPage'));
const PromoPage = lazyAdmin(() => import('./admin/PromoPage'));
const BrandOrderPage = lazyAdmin(() => import('./admin/BrandOrderPage'));
const PriceDetailPage = lazyAdmin(() => import('./admin/PriceDetailPage'));
const BackupsPage = lazyAdmin(() => import('./admin/BackupsPage'));

export const ADMIN_SECTIONS = [
  { key: 'tree', label: '产品覆盖' },
  { key: 'benchmark', label: '竞品对标' },
  { key: 'promo', label: '大促档期' },
  { key: 'brands', label: '对比品牌顺序' },
  { key: 'price', label: '价格明细' },
  { key: 'backups', label: '备份恢复' },
] as const;
export type AdminSection = (typeof ADMIN_SECTIONS)[number]['key'];

/** 静态只读版隐藏的分区：备份恢复只有服务器有（只读版没有可展示的内容） */
const SERVER_ONLY: AdminSection[] = ['backups'];

/** ?s= 参数 → 分区。旧链接的 io / clean 已并入「价格明细」合并页；未知值落产品覆盖 */
function resolveSection(s: string | null | undefined): AdminSection | null {
  const v = (s ?? '').trim();
  if (v === 'io' || v === 'clean') return 'price';
  return ADMIN_SECTIONS.some((x) => x.key === v) ? (v as AdminSection) : null;
}

function initialSection(): AdminSection {
  try {
    return resolveSection(new URLSearchParams(window.location.search).get('s')) ?? 'tree';
  } catch {
    return 'tree';
  }
}

export default function Config() {
  const role = useRole();
  const canEdit = canEditConfig(role);
  const staticRO = isStaticReadOnly();
  const sections = ADMIN_SECTIONS.filter((s) => !staticRO || !SERVER_ONLY.includes(s.key));
  const [section, setSectionRaw] = useState<AdminSection>(initialSection);
  const [priceFilters, setPriceFilters] = useState<PriceFilters>({});

  const setSection = (key: AdminSection): void => {
    setSectionRaw(key);
    writeUrlPatch({ s: key }); // ?s= 与分区实时同步（replaceState，不产生历史记录）
  };

  if (!canAccessAdmin(role)) {
    return (
      <div style={{ height: '100%', background: color.canvasSoft }}>
        <PageHeader />
        <main style={{ padding: space.lg, fontSize: 12, color: color.body }}>数据管理只对管理员开放。</main>
      </div>
    );
  }

  return (
    <div style={{ height: '100%', overflowY: 'auto', background: color.canvasSoft }} data-lpl-scroll>
      <PageHeader />
      <nav
        aria-label="数据管理分区"
        role="tablist"
        style={{ display: 'flex', gap: space.lg, padding: `0 ${space.lg}px`, background: color.canvas, borderBottom: `1px solid ${color.hairline}` }}
      >
        {sections.map((s) => {
          const on = s.key === section;
          return (
            <button
              key={s.key}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => {
                if (!on && confirmLeave()) setSection(s.key);
              }}
              style={{
                height: 40,
                padding: '0 2px',
                border: 'none',
                borderBottom: `2px solid ${on ? color.ink : 'transparent'}`,
                background: 'transparent',
                fontSize: 13,
                fontWeight: on ? 600 : 400,
                color: on ? color.ink : color.body,
                cursor: on ? 'default' : 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {s.label}
            </button>
          );
        })}
      </nav>
      <main style={{ padding: `${space.base}px ${space.lg}px ${space.lg}px` }}>
        {staticRO && <StaticNotice />}
        {/* 两字按钮（改值 / 删除 / 忽略）不插空格：表格行内按钮保持紧凑 */}
        <ConfigProvider button={{ autoInsertSpace: false }}>
        <Suspense fallback={<Spin style={{ display: 'block', margin: `${space.xl}px auto` }} />}>
          {section === 'tree' && <ProductTreePage />}
          {section === 'benchmark' && <BenchmarkPage canEdit={canEdit} />}
          {section === 'promo' && <PromoPage canEdit={canEdit} />}
          {section === 'brands' && <BrandOrderPage canEdit={canEdit} />}
          {section === 'price' && <PriceDetailPage canEdit={canEdit} filters={priceFilters} onFiltersChange={setPriceFilters} />}
          {section === 'backups' && <BackupsPage canEdit={canEdit} />}
        </Suspense>
        </ConfigProvider>
      </main>
    </div>
  );
}
