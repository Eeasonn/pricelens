// ============================================================
// 共享页头（预警中心重构）：四页统一 64px 铬架——左 = 品牌标记 + 快捷搜索；
// 右 = 管理页签（配置/预警）。价格/量价/定价推演改由筛选栏下的图表页签承接。
// 2026-11-27（PriceAgent 改造）：
// · 品牌名 PriceLens → PriceAgent，品牌标记 = 墨色圆角方块 + 白色 P
//   （PriceAgentMark，与 favicon 同造型）；
// · 「单国家分析」徽标退役（入口不再重复口径文字，国家口径由筛选栏国家选择器表达）；
// · 国家选择器（地区部 → 国家）从页头下移到筛选栏原「产业」槽位——产业不再作为
//   独立筛选控件，并入「产业与产品」选择面板作全局范围开关（见 FilterBar /
//   ProductPickerModal）。
// + 页签当前页墨色下划线指示。配置页的「保存配置」走 extra 插槽。
// 第一百三十七轮：右上角新增问号入口 → 数据口径说明弹窗（取价/默认店铺/
// 比价/销量估算/数据质量等全部处理规则的业务语言说明）。
// 第一百八十二轮（评审落地）：①置灰的「总览」「区域分析」撤出页头（不可用的
// 入口不再长期占据主导航，功能随迭代回归时再上架）②描边按钮页签改安静的文字
// 页签 + 当前页唯一下划线指示，降低控制面板感 ③分析页签与管理页签之间加短
// 竖线轻微分组 ④当前页 aria-current="page" ⑤页头允许换行（窄视口不再横向裁切）。
// 第一百八十五轮（外部 UX 审计落地）：管理页返回入口从「仅站点徽标可点」补上
// 可见的「返回看板」轻量文字按钮——徽标自身不表意，纯图标/文字化名不可发现；
// 文字按钮紧随徽标、同行为（回看板），分析页不显示。
// ============================================================
import { useState, type ReactNode } from 'react';
import { Tooltip } from 'antd';
import { QuestionCircleOutlined } from '@ant-design/icons';
import { usePage, type Page } from '../state/PageContext';
import DataHelpModal from './DataHelpModal';
import PriceAgentMark, { BRAND_NAME } from './PriceAgentMark';
// 2026-12-01（C1-1 / C1-4）：页头快速筛选（PriceTrendSearch，⌘K）删除；「问 PriceAgent」「预警」
// 入口保留位置、置灰并标「2.0 功能」（实现代码已移除，见 ComingSoonEntry）。
import { RobotOutlined } from '@ant-design/icons';
import ComingSoonEntry from './ComingSoonEntry';
import { color, fontSize, radius, shadow, space } from '../theme/tokens';
import { canAccessAdmin } from '../access/role';
import { logout, useAuthSession } from '../auth/session';

/** 页头只留管理页签。图表内容的切换在筛选栏下方（ChartContentBar）。
 *  量价预测页签已退役（WP6 集成 8.1 Step 3）：预测页入分析壳后，其入口
 *  与当前标识统一在 ChartContentBar——同一页面只允许一处 aria-current。
 *  2026-11-27（演进版退场）：「情报中心」页下线，页签入口随之删除
 *  （稳定版此前即不渲染该入口，DOM 不变）。 */
// 2026-12-01 深夜 Eason：「数据管理」从页签挪到右上角、放在账号名（admin）左边
const TABS: { page: Page; label: string; admin?: boolean }[] = [];

export default function PageHeader({ extra }: { title?: string; extra?: ReactNode }) {
  const { go, page } = usePage();
  const [helpOpen, setHelpOpen] = useState(false);
  const session = useAuthSession();
  // B0：「数据管理」只对 admin 显示（未登录看不到整站；viewer 不显示入口）
  const tabs = TABS.filter((t) => !t.admin || canAccessAdmin(session?.role ?? null));
  const managementPage = page === 'config';
  return (
    <header
      className="lpl-page-header"
      style={{
        minHeight: 64,
        flexShrink: 0,
        background: color.canvas,
        boxShadow: shadow.l1,
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: `4px ${space.md}px`,
        padding: `4px ${space.lg}px`,
        boxSizing: 'border-box',
      }}
    >
      <div className="lpl-page-header-main" style={{ display: 'flex', alignItems: 'center', gap: space.md, minWidth: 0 }}>
        {managementPage ? (
          // 管理页的返回入口：分析页签已移至图表卡页签行（ChartContentBar），
          // 这里以站点徽标承担「回看板」（悬停变蓝给出可点反馈）
          <>
            <button
              type="button"
              onClick={() => go('dashboard')}
              title="返回价格走势"
              aria-label="返回价格走势"
              className="lpl-logo-home"
              style={{
                padding: 0,
                border: 'none',
                background: 'transparent',
                font: 'inherit',
                fontSize: fontSize.bodyMd,
                fontWeight: 600,
                color: color.ink,
                cursor: 'pointer',
                transition: 'color 160ms ease',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <PriceAgentMark size={22} />
              {BRAND_NAME}
            </button>
            {/* 第一百八十五轮（外部 UX 审计落地）：可见的返回文字——徽标可点但
                不表意，补一枚轻量文字按钮（与徽标同行为）；文字本身即可访问名，
                悬停变蓝走 .lpl-back-home（与徽标悬停同语言） */}
            <button
              type="button"
              onClick={() => go('dashboard')}
              title="返回价格走势"
              className="lpl-back-home"
              style={{
                padding: 0,
                border: 'none',
                background: 'transparent',
                font: 'inherit',
                fontSize: 12,
                color: color.mute,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                transition: 'color 160ms ease',
              }}
            >
              返回看板
            </button>
          </>
        ) : (
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              fontSize: fontSize.bodyMd,
              fontWeight: 600,
              color: color.ink,
              whiteSpace: 'nowrap',
            }}
          >
            <PriceAgentMark size={22} />
            {BRAND_NAME}
          </span>
        )}
      </div>
      <div className="lpl-page-header-actions" style={{ display: 'flex', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' }}>
        <ComingSoonEntry
          label={`问 ${BRAND_NAME}`}
          icon={<RobotOutlined />}
          style={{ height: 30, padding: '0 10px', border: `1px solid ${color.hairline}`, borderRadius: radius.control, background: color.canvas, fontSize: 12 }}
        />
        <nav className="lpl-page-nav" aria-label="页面" style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          {tabs.map((t) => (
            <span key={t.page} style={{ display: 'inline-flex', alignItems: 'center', gap: 14 }}>
              <button
                type="button"
                aria-current={page === t.page ? 'page' : undefined}
                onClick={page === t.page ? undefined : () => go(t.page)}
                style={{
                  height: 30,
                  padding: '0 2px',
                  borderBottom: `2px solid ${page === t.page ? color.ink : 'transparent'}`,
                  fontSize: 13,
                  fontWeight: page === t.page ? 600 : 400,
                  color: page === t.page ? color.ink : color.body,
                  cursor: page === t.page ? 'default' : 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                {t.label}
              </button>
            </span>
          ))}
          <ComingSoonEntry label="预警" />
        </nav>
        {extra}
        <Tooltip title="数据口径说明">
          <button
            type="button"
            aria-label="数据口径说明"
            onClick={() => setHelpOpen(true)}
            style={{
              width: 24,
              height: 24,
              display: 'grid',
              placeItems: 'center',
              border: `1px solid ${color.hairline}`,
              borderRadius: radius.pill,
              background: color.canvas,
              color: color.mute,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <QuestionCircleOutlined style={{ fontSize: 13 }} />
          </button>
        </Tooltip>
        {session && canAccessAdmin(session.role ?? null) && (
          <button
            type="button"
            data-testid="header-admin"
            aria-current={managementPage ? 'page' : undefined}
            onClick={() => go('config')}
            style={{ height: 24, padding: '0 10px', border: `1px solid ${managementPage ? color.ink : color.hairline}`, borderRadius: radius.pill, background: color.canvas, color: managementPage ? color.ink : color.body, font: 'inherit', fontSize: fontSize.caption, fontWeight: managementPage ? 600 : 400, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}
          >
            数据管理
          </button>
        )}
        {session && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: space.sm, fontSize: fontSize.caption, color: color.mute }}>
            <span data-testid="header-user" style={{ whiteSpace: 'nowrap' }}>{session.user}</span>
            <button
              type="button"
              onClick={() => void logout()}
              className="lpl-back-home"
              style={{ padding: 0, border: 'none', background: 'transparent', font: 'inherit', fontSize: fontSize.caption, color: color.mute, cursor: 'pointer', whiteSpace: 'nowrap' }}
            >
              退出
            </button>
          </span>
        )}
      </div>
      <DataHelpModal open={helpOpen} onClose={() => setHelpOpen(false)} />
    </header>
  );
}
