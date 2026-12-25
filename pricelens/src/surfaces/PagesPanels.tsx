// 公开看板首屏只需要产品组。保留原有触发器，按用户意图预取隐藏面板，点击时在原位置等待。
import { lazy, Suspense, useEffect, useState, type ComponentProps, type FunctionComponent } from 'react';
import { useBriefingStore } from '../briefing/store';
import Flyout, { type FlyoutProps } from '../components/ProductPicker/ProductPickerFlyout';
import { color, fontSize, space } from '../theme/tokens';
import { loadColumns, loadPlacement } from './pagesViews';

function deferred<P extends object>(load: () => Promise<{ default: FunctionComponent<P> }>, label: string) {
  const Panel = lazy(load);
  function Block(props: ComponentProps<typeof Panel> & React.Attributes) {
    return (
      <Suspense fallback={
        <div role="status" style={{ padding: space.lg, color: color.body, fontSize: fontSize.bodySm }}>
          正在加载{label}…
        </div>
      }>
        <Panel {...props} />
      </Suspense>
    );
  }
  // import 模块由浏览器去重。鼠标经过但没有打开控件时，不在后台挂载组件。
  Block.prepare = () => { void load().catch(() => undefined); };
  return Block;
}

const loadPicker = async () => ({ default: (await import('../components/ProductPicker/ProductPickerModal')).PickerPanel });
const Picker = deferred(loadPicker, '产品列表');

export function ProductPickerFlyout(props: FlyoutProps) {
  return <Flyout {...props} Panel={Picker} prepare={Picker.prepare} />;
}

export const ColumnsView = deferred(loadColumns, '图表');
export const PlacementDetailTable = deferred(loadPlacement, '摆位明细');
export const PlatformCompareView = deferred(() => import('../chart/PriceTrend/PlatformCompareView'), '多平台对比');

export const loadCapture = () => import('../briefing/capture');
const loadSidebar = () => import('../briefing/BriefingSidebar');
const Sidebar = lazy(loadSidebar);
export const prepareBriefing = () => { void loadSidebar().catch(() => undefined); };

export function BriefingSidebar(props: ComponentProps<typeof Sidebar>) {
  const { open } = useBriefingStore();
  // Keep preview, editing and export state alive after the panel first opens.
  const [opened, setOpened] = useState(false);
  useEffect(() => { if (open) setOpened(true); }, [open]);
  if (!open && !opened) return null;
  return <Suspense fallback={null}><Sidebar {...props} /></Suspense>;
}
