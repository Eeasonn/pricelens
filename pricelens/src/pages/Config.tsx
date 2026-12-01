// ============================================================
// 数据管理台（占位，2026-12-01 数据重构）：旧配置页（浏览器 LPL3.config.* 配置层、对标人工层、
// 默认店铺、规则字典、数据包导入）随旧派生引擎一起退役。数据改由服务器管理台维护
// （9 张表 · /api/tables*，需管理员会话），新管理台界面在前端线（分支 1）整页重做。
// ============================================================
import PageHeader from '../components/PageHeader';
import { color, fontSize, radius, shadow, space } from '../theme/tokens';

export default function Config() {
  return (
    <div style={{ height: '100%', overflowY: 'auto', background: color.canvasSoft }} data-lpl-scroll>
      <PageHeader title="数据管理台" />
      <main style={{ padding: space.lg }}>
        <section style={{ background: color.canvas, borderRadius: radius.card, boxShadow: shadow.l1, padding: space.lg }}>
          <h1 style={{ margin: 0, fontSize: fontSize.displaySm, fontWeight: 600, color: color.ink }}>数据管理台</h1>
          <p style={{ margin: `${space.sm}px 0 0`, fontSize: fontSize.bodySm, color: color.body }}>重构中</p>
        </section>
      </main>
    </div>
  );
}
