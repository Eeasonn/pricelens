// ============================================================
// 数据管理台（2026-12-01 B，替换旧配置页）：页头下一条二级导航（墨色文字 + 2px 墨色下划线，
// DESIGN.md 记录的例外）——产品树 · 竞品对标 · 大促档期 · 对比品牌顺序 · 价格明细 · 导入导出 · 数据清洁 · 备份恢复。
// 只对 admin 可见（页头入口已按角色隐藏；这里再兜一次底）。静态模式只读：顶部中性说明，
// 所有编辑 / 导入 / 恢复 / 清洁处理入口隐藏。数据访问统一走 data/adminApi.ts。
// 决策见 .impeccable/surfaces/admin-*.md。
// ============================================================
import { lazy, Suspense, useState } from 'react';
import { ConfigProvider, Spin } from 'antd';
import PageHeader from '../components/PageHeader';
import { canAccessAdmin, canEditConfig, isStaticReadOnly, useRole } from '../access/role';
import { color, fontSize, space } from '../theme/tokens';
import { StaticNotice } from './admin/adminUi';
import type { PriceFilters } from './admin/PriceDetailPage';
import { confirmLeave } from '../state/PageContext';

const ProductTreePage = lazy(() => import('./admin/ProductTreePage'));
const BenchmarkPage = lazy(() => import('./admin/BenchmarkPage'));
const PromoPage = lazy(() => import('./admin/PromoPage'));
const BrandOrderPage = lazy(() => import('./admin/BrandOrderPage'));
const PriceDetailPage = lazy(() => import('./admin/PriceDetailPage'));
const ImportExportPage = lazy(() => import('./admin/ImportExportPage'));
const CleanCheckPage = lazy(() => import('./admin/CleanCheckPage'));
const BackupsPage = lazy(() => import('./admin/BackupsPage'));

export const ADMIN_SECTIONS = [
  { key: 'tree', label: '产品树' },
  { key: 'benchmark', label: '竞品对标' },
  { key: 'promo', label: '大促档期' },
  { key: 'brands', label: '对比品牌顺序' },
  { key: 'price', label: '价格明细' },
  { key: 'io', label: '导入导出' },
  { key: 'clean', label: '数据清洁' },
  { key: 'backups', label: '备份恢复' },
] as const;
export type AdminSection = (typeof ADMIN_SECTIONS)[number]['key'];

/** 静态只读版隐藏的分区：数据清洁与备份恢复只有服务器有（只读版没有可展示的内容） */
const SERVER_ONLY: AdminSection[] = ['clean', 'backups'];

export default function Config() {
  const role = useRole();
  const canEdit = canEditConfig(role);
  const staticRO = isStaticReadOnly();
  const sections = ADMIN_SECTIONS.filter((s) => !staticRO || !SERVER_ONLY.includes(s.key));
  const [section, setSection] = useState<AdminSection>('tree');
  const [priceFilters, setPriceFilters] = useState<PriceFilters>({});

  if (!canAccessAdmin(role)) {
    return (
      <div style={{ height: '100%', background: color.canvasSoft }}>
        <PageHeader />
        <main style={{ padding: space.lg, fontSize: fontSize.bodySm, color: color.body }}>数据管理只对管理员开放。</main>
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
          {section === 'io' && <ImportExportPage canEdit={canEdit} priceFilters={priceFilters} onGoBackups={() => setSection('backups')} />}
          {section === 'clean' && <CleanCheckPage canEdit={canEdit} />}
          {section === 'backups' && <BackupsPage canEdit={canEdit} />}
        </Suspense>
        </ConfigProvider>
      </main>
    </div>
  );
}
