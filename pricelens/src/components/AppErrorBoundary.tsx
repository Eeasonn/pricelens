import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button, Popconfirm, Spin } from 'antd';
import { color, fontSize, radius, shadow, space } from '../theme/tokens';
import { isChunkLoadError, isSelfHealPending, selfHealReload } from './chunkSelfHeal';
import { LPL } from '../state/lplKeys';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * 页面级兜底，避免图表或第三方控件的渲染异常把整个应用变成白屏。
 * 恢复按钮只重置边界状态，不刷新页面，因此用户已经填写的筛选仍会保留。
 * 2026-12-02（第六轮①，Eason）：chunk 加载失败类错误（旧标签页 × 新构建 hash）显示
 * 「页面已更新，正在为你刷新…」并自动整页刷新（与 Config.lazyAdmin 同一套 sessionStorage
 * 守卫，10 秒最多一次）；守卫拦下（刚自动刷新过又失败 = 真故障）时维持原错误卡。
 * 2026-12-04 审计修复 D-09：「重试」只重置边界状态——崩溃若由持久化的视图状态或地址参数引起，
 * 「重试」与「刷新页面」都会回到同一张错误卡。增加「重置视图状态后重试」的出口；错误卡上显示当前地址参数。
 */

/** 重置视图状态后整页重载：清掉会话里的视图快照（本应用的 LPL3.* 键）与持久化的筛选状态，去掉地址里的查询串。
 *  登录会话、配置表、模板等业务数据不动。 */
function resetViewStateAndReload(): void {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i -= 1) {
      const key = sessionStorage.key(i);
      if (key && /^lpl3\./i.test(key)) sessionStorage.removeItem(key);
    }
    localStorage.removeItem(LPL.filters);
  } catch {
    /* 存储不可用：照常重载 */
  }
  window.location.replace(`${window.location.origin}${window.location.pathname}`);
}
export default class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null };
  private healing = false;

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // 只记录摘要和组件栈，避免把状态里的价格数据写入日志。
    console.error('[PriceLens] render failed', error.message, info.componentStack);
    if (isChunkLoadError(error)) {
      // lazy 包装已触发过 reload（守卫会拦下这次）时也算「正在刷新」——不要闪一下错误卡
      this.healing = selfHealReload() || isSelfHealPending();
      // componentDidCatch 在首次错误渲染之后才跑：显式触发一次重渲染，切到「正在刷新」卡
      if (this.healing) this.setState({ error });
    }
  }

  private retry = (): void => {
    this.setState({ error: null });
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (isChunkLoadError(error)) {
      if (this.healing) {
        return (
          <main
            role="status"
            style={{
              minHeight: '100%',
              display: 'grid',
              placeItems: 'center',
              padding: space.xl,
              boxSizing: 'border-box',
              background: color.canvasSoft,
            }}
          >
            <section
              style={{
                width: 'min(420px, 100%)',
                padding: space.xl,
                background: color.canvas,
                border: `1px solid ${color.hairline}`,
                borderRadius: radius.card,
                boxShadow: shadow.l2,
                textAlign: 'center',
              }}
            >
              <h1 style={{ margin: 0, fontSize: fontSize.displaySm, color: color.ink }}>页面已更新，正在为你刷新…</h1>
              <p style={{ margin: `${space.md}px 0 0`, color: color.body, lineHeight: 1.6, fontSize: fontSize.caption }}>
                应用发布了新版本，正在加载最新页面。
              </p>
              <Spin style={{ marginTop: space.lg }} />
            </section>
          </main>
        );
      }
      // 守卫拦下：刚自动刷新过仍失败 = 真故障，维持原错误卡（手动「刷新页面」可用）
    }
    return (
      <main
        role="alert"
        style={{
          minHeight: '100%',
          display: 'grid',
          placeItems: 'center',
          padding: space.xl,
          boxSizing: 'border-box',
          background: color.canvasSoft,
        }}
      >
        <section
          style={{
            width: 'min(520px, 100%)',
            padding: space.xl,
            background: color.canvas,
            border: `1px solid ${color.hairline}`,
            borderRadius: radius.card,
            boxShadow: shadow.l2,
          }}
        >
          <h1 style={{ margin: 0, fontSize: fontSize.displaySm, color: color.ink }}>页面暂时无法显示</h1>
          <p style={{ margin: `${space.md}px 0`, color: color.body, lineHeight: 1.6 }}>
            当前视图遇到异常。可以先重试；如果问题持续，请把下方错误摘要提供给维护人员。
          </p>
          <code
            style={{
              display: 'block',
              maxHeight: 96,
              overflow: 'auto',
              padding: space.sm,
              background: color.canvasSoft2,
              borderRadius: radius.control,
              color: color.body,
              fontSize: fontSize.caption,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            {error.message || 'Unknown render error'}
          </code>
          {/* 报障时说得清是哪条链接：有地址参数才显示（审计 D-09） */}
          {window.location.search && (
            <p data-testid="error-boundary-search" style={{ margin: `${space.sm}px 0 0`, color: color.mute, fontSize: fontSize.caption, wordBreak: 'break-all' }}>
              地址参数 {window.location.search}
            </p>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: space.sm, marginTop: space.lg }}>
            <Button type="primary" onClick={this.retry}>重试</Button>
            <Button onClick={() => window.location.reload()}>刷新页面</Button>
            <Popconfirm
              title="将清除已保存的筛选与产品选择"
              okText="重置"
              cancelText="取消"
              onConfirm={resetViewStateAndReload}
            >
              <Button>重置视图状态后重试</Button>
            </Popconfirm>
          </div>
        </section>
      </main>
    );
  }
}
