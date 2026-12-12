// 图表卡片上沿的导航行：价格走势 / 量价走势 两个平级页签。
// 第一百八十九轮定版（Eason，收敛此前双层页签讨论）：价格走势默认承载多产品
// 对比，常驻「多产品对比」子页签退役；多平台对比降为图表工具行右端的轻量文字
// 入口（ChartToolbar.compareEntry），进入后原位变「← 返回多产品对比」——主导航
// 任意时刻只有一处选中（墨色 + 600 字重 + 墨色下划线），不再有父子双高亮。
// 点「价格走势」永远落回多产品对比；在多平台对比中主导航仍只有「价格走势」选中。
// 2026-12-01：量价走势页签置灰为「2.0 功能」（实现移除）；定价推演（量价推演）Eason 定为 3.0 功能，
// 页签同样置灰、标「3.0 功能」（实现代码已移除，留在留档分支 archive/stable-20261130）。
// 2026-11-27（演进版退场）：「大盘走势」「量价预测」两页下线，对应页签随之删除
// （稳定版此前即不渲染这两枚页签，DOM 不变）。
import type { ReactNode } from 'react';
import { usePage } from '../state/PageContext';
import ComingSoonEntry from './ComingSoonEntry';
import { useChartContent } from '../state/chartContent';
import { color, radius, space } from '../theme/tokens';

/** 导航页签：文字 + 墨色下划线表达当前项（aria-current，不依赖颜色单一表达）。
 *  wip（2026-11-27 施工中标记）：文字降为弱灰、尾随「施工中」中性小药丸，仍可点击
 *  （仅视觉降级 ≠ 禁用）；激活态文字回墨色、下划线照常；可访问名带「（施工中）」。 */
function Tab({
  active,
  disabled,
  wip,
  onClick,
  children,
  title,
}: {
  active?: boolean;
  disabled?: boolean;
  wip?: boolean;
  onClick?: () => void;
  children: string;
  title?: string;
}) {
  return (
    <button
      type="button"
      aria-current={active && !disabled ? 'page' : undefined}
      aria-disabled={disabled || undefined}
      aria-label={wip ? `${children}（施工中）` : undefined}
      title={title}
      onClick={disabled ? undefined : onClick}
      className="lpl-chart-tab"
      style={{
        height: 32,
        marginBottom: -1,
        padding: '0 2px',
        border: 'none',
        borderBottom: `2px solid ${active && !disabled ? color.ink : 'transparent'}`,
        background: 'transparent',
        color: disabled ? color.hairlineStrong : wip && !active ? color.mute : active ? color.ink : color.body,
        font: 'inherit',
        fontSize: 13,
        fontWeight: active && !disabled ? 600 : 400,
        cursor: disabled ? 'not-allowed' : 'pointer',
        whiteSpace: 'nowrap',
        transition: 'color 160ms ease, border-color 160ms ease',
      }}
    >
      {children}
      {wip && (
        <span
          aria-hidden
          style={{
            marginLeft: 6,
            padding: '1px 6px',
            border: `1px solid ${color.hairlineStrong}`,
            borderRadius: radius.pill,
            background: color.canvasSoft2,
            color: color.mute,
            fontSize: 11,
            fontWeight: 400,
            lineHeight: '14px',
            verticalAlign: 1,
          }}
        >
          施工中
        </span>
      )}
    </button>
  );
}

export default function ChartContentBar({ extra }: { extra?: ReactNode } = {}) {
  const { page, go } = usePage();
  const { setPriceSubview } = useChartContent();
  const priceOn = page === 'dashboard';

  const openPrice = (): void => {
    // 恒落回多产品对比（189 定版状态规则）：从量价走势返回、在多平台对比中点
    // 主导航，都回到多产品视图；多平台自身的筛选由入口/返回钮管理
    setPriceSubview('products');
    if (page !== 'dashboard') go('dashboard');
  };

  return (
    <nav
      aria-label="图表内容"
      style={{
        display: 'flex',
        alignItems: 'flex-end',
        gap: 22,
        padding: `10px ${space.lg}px 0`,
        borderBottom: `1px solid ${color.hairline}`,
      }}
    >
      <Tab active={priceOn} onClick={openPrice}>价格走势</Tab>
      {/* 2026-12-01（C1-4）：量价走势实现移除，页签保留位置、置灰并标「2.0 功能」 */}
      <ComingSoonEntry label="量价走势" height={32} style={{ marginBottom: -1 }} />
      {/* 2026-12-01（Eason）：量价推演 = 3.0 功能；入口保留位置、置灰 */}
      {extra != null && (
        <div style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center' }}>
          {extra}
        </div>
      )}
    </nav>
  );
}
