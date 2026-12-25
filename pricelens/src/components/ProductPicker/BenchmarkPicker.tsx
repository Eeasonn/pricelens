import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { Checkbox, Popover } from 'antd';
import { CloseOutlined } from '@ant-design/icons';
import type { PlatformQuery } from '../../dataModel/types';
import { groupsFromBenchmark } from '../../state/benchmark';
import type { ProductSelection } from '../../state/filtersTypes';
import { selKey } from '../../state/mainSelection';
import { color, fontSize, radius, selectAccent, selectSoftInk, shadow, space } from '../../theme/tokens';
import { fullModelName } from '../BrandMark';
import { brandOfModel, configTextOf, modelNameOf } from '../ProductCascader/tree';
import { POPOVER_Z, useTopEscClose } from './pickerBits';

const nameOf = (s: ProductSelection) => fullModelName(brandOfModel(s.modelId), modelNameOf(s.modelId));
const specOf = (s: ProductSelection) => configTextOf(s.romram) || '标准版';

const PANEL_WIDTH = 288;

type Preview = {
  items: ProductSelection[];
  checked: ReadonlySet<string>;
  rightOffset: number;
};

/** 只查询点开的来源。清单内的改动在第二次点击同一按钮时才写入草稿。 */
export default function BenchmarkPicker({
  sources, countryCode, platform, allowCrossCountry = false, picked, onBring, onRemove, testId,
}: {
  /** 单个配置，或按档位查看同一型号时已经选中的全部配置。 */
  sources: ProductSelection[];
  countryCode: string;
  platform?: PlatformQuery | null;
  allowCrossCountry?: boolean;
  picked: ReadonlySet<string>;
  onBring: (source: ProductSelection, items: ProductSelection[]) => void;
  onRemove?: (source: ProductSelection, items: ProductSelection[]) => void;
  testId: string;
}) {
  // 多配置时来源均已在组内，沿用首项作为加入和移除操作的来源。
  const source = sources[0];
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const open = preview !== null;
  const close = () => setPreview(null);
  useTopEscClose(open, close);

  const show = () => {
    // 档位行的右侧还可能有配置和价格。为整行留出空间，不挤动或遮住这些字段。
    const trigger = button.current?.getBoundingClientRect();
    const row = button.current?.closest('.lpl-picker-row')?.getBoundingClientRect();
    const room = PANEL_WIDTH + 2 * space.base;
    const rightOffset = row && trigger && window.innerWidth - row.right > room
      ? Math.round(row.right - trigger.right) + space.md : 0;
    const items = groupsFromBenchmark(sources, countryCode, platform, { allowCrossCountryFallback: allowCrossCountry });
    setPreview({ items, checked: new Set(items.map(selKey)), rightOffset });
  };

  const toggle = (key: string) => {
    setPreview(prev => {
      if (!prev) return null;
      const checked = new Set(prev.checked);
      if (checked.has(key)) checked.delete(key);
      else checked.add(key);
      return { ...prev, checked };
    });
  };
  const added = preview?.items.filter(x => preview.checked.has(selKey(x)) && !picked.has(selKey(x))) ?? [];
  const removed = preview?.items.filter(x => !preview.checked.has(selKey(x)) && picked.has(selKey(x))) ?? [];
  const apply = () => {
    if (removed.length) onRemove?.(source, removed);
    if (added.length) onBring(source, added);
    close();
  };

  const spec = sources.length === 1 ? specOf(source) : `已选 ${sources.length} 个配置`;
  const label = `${nameOf(source)} ${spec} 的竞品`;
  const changing = added.length > 0 || removed.length > 0;
  const unit = new Set(added.map(x => x.modelId)).size === added.length ? '款' : '项';
  const action = removed.length ? '确认更改' : added.length ? `加入 ${added.length} ${unit}` : '收起';
  const summary = () => {
    if (!preview?.items.length) return sources.length > 1 ? '已选配置均暂无匹配竞品' : '该配置暂无匹配竞品';
    if (removed.length) return added.length
      ? `加入 ${added.length} 项，移除 ${removed.length} 项` : `将移除 ${removed.length} 项竞品`;
    if (preview.items.every(x => picked.has(selKey(x)))) return '竞品已全部加入';
    if (added.length && !picked.has(selKey(source))) return `同时选中本品 ${spec}`;
    return `本品 ${spec}`;
  };

  // 按钮同时负责确认，打开后保持焦点；浮窗在 portal 里，Tab 需要跨容器往返。
  const handleTab = (event: KeyboardEvent<HTMLElement>) => {
    if (!open || event.key !== 'Tab') return;
    const controls = panel.current?.querySelectorAll<HTMLElement>('button:enabled, input:enabled');
    if (!controls?.length) return;
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (event.target === button.current) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus({ preventScroll: true });
    } else if (event.target === (event.shiftKey ? first : last)) {
      event.preventDefault();
      button.current?.focus({ preventScroll: true });
    }
  };

  return (
    <Popover
      open={open}
      trigger="click"
      onOpenChange={next => { if (!next) close(); }}
      placement={preview?.rightOffset ? 'right' : 'bottomRight'}
      align={preview?.rightOffset ? { offset: [preview.rightOffset, 0] } : undefined}
      arrow={false}
      autoAdjustOverflow
      destroyOnHidden
      zIndex={POPOVER_Z + 1}
      styles={{ body: {
        background: color.canvas, boxShadow: shadow.l5, borderRadius: radius.card, padding: space.xs,
        width: preview?.items.length ? `min(${PANEL_WIDTH}px, calc(100vw - ${2 * space.md}px))` : 'auto',
      } }}
      content={preview ? (
        <div
          ref={panel}
          id={id}
          data-testid="benchmark-picker"
          role="dialog"
          aria-label={label}
          onClick={e => e.stopPropagation()}
          onKeyDown={handleTab}
          style={{ color: color.ink, fontSize: fontSize.caption, lineHeight: '18px' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: space.sm, height: 24, paddingLeft: space.sm, color: color.body }}>
            <span className="lpl-ellipsis" aria-live="polite">{summary()}</span>
            <button
              type="button"
              className="lpl-pk-ghost"
              aria-label="取消预览"
              onClick={() => { close(); button.current?.focus({ preventScroll: true }); }}
              style={{ display: 'grid', placeItems: 'center', width: 24, height: 24, padding: 0, color: color.mute, fontSize: fontSize.caption, border: 0, background: 'transparent', cursor: 'pointer', borderRadius: radius.control }}
            >
              <CloseOutlined />
            </button>
          </div>
          <div className="lpl-tier-scroll" style={{ maxHeight: 'min(168px, 30vh)', overflowY: 'auto' }}>
            {preview.items.map(item => {
              const key = selKey(item);
              const selected = preview.checked.has(key);
              const existing = picked.has(key);
              return (
                <Checkbox
                  key={key}
                  className="lpl-benchmark-choice"
                  checked={selected}
                  disabled={existing && !onRemove}
                  onChange={() => toggle(key)}
                  style={{ display: 'flex', alignItems: 'center', minHeight: 28, padding: `0 ${space.sm}px`, margin: 0, width: '100%', fontSize: fontSize.caption, borderRadius: radius.control }}
                >
                  <span className="lpl-ellipsis" title={`${nameOf(item)} ${specOf(item)}`} style={{ flex: '1 1 auto', minWidth: 0, color: selected ? color.ink : color.body }}>{nameOf(item)}</span>
                  <span className="tnum" style={{ whiteSpace: 'nowrap', color: color.body }}>{specOf(item)}</span>
                  {existing && <span style={{ whiteSpace: 'nowrap', color: selectSoftInk }}>{selected ? '已选' : '移除'}</span>}
                </Checkbox>
              );
            })}
          </div>
        </div>
      ) : <></>}
    >
      <button
        type="button"
        ref={button}
        data-testid={testId}
        aria-label={open ? action : `查看 ${label}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={e => { e.stopPropagation(); if (open) apply(); else show(); }}
        onKeyDown={handleTab}
        className={open ? 'lpl-benchmark-trigger' : 'lpl-benchmark-trigger lpl-pk-ghost'}
        style={{
          height: 20, padding: '0 5px', flexShrink: 0, borderRadius: radius.control,
          border: `1px solid ${open ? selectAccent : color.hairline}`,
          background: changing ? selectSoftInk : color.canvas, color: changing ? color.canvas : open ? selectSoftInk : color.body,
          font: 'inherit', fontSize: fontSize.caption, fontWeight: 500, cursor: 'pointer', whiteSpace: 'nowrap',
        }}
      >
        {open ? action : '竞品'}
      </button>
    </Popover>
  );
}
