// 价格走势始终返回多产品对比。管理账号另可见已归档的量价走势占位。
import { useAdminViews } from '../access/role';
import type { ReactNode } from 'react';
import { usePage } from '../state/PageContext';
import ComingSoonEntry from './ComingSoonEntry';
import { useChartContent } from '../state/chartContent';
import { color, space } from '../theme/tokens';

/** 导航页签：文字 + 墨色下划线表达当前项（aria-current，不依赖颜色单一表达）。 */
function Tab({
  active,
  onClick,
  children,
  title,
}: {
  active?: boolean;
  onClick?: () => void;
  children: string;
  title?: string;
}) {
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      title={title}
      onClick={onClick}
      className="lpl-chart-tab"
      style={{
        height: 32,
        marginBottom: -1,
        padding: '0 2px',
        border: 'none',
        borderBottom: `2px solid ${active ? color.ink : 'transparent'}`,
        background: 'transparent',
        color: active ? color.ink : color.body,
        font: 'inherit',
        fontSize: 13,
        fontWeight: active ? 600 : 400,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
        transition: 'color 160ms ease, border-color 160ms ease',
      }}
    >
      {children}
    </button>
  );
}

export default function ChartContentBar({ extra }: { extra?: ReactNode } = {}) {
  const adminViews = useAdminViews();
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
      {adminViews && <ComingSoonEntry label="量价走势" height={32} style={{ marginBottom: -1 }} />}
      {extra != null && (
        <div style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center' }}>
          {extra}
        </div>
      )}
    </nav>
  );
}
