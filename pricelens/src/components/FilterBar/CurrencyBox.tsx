// 币种与粒度使用同款 32px Segmented；切换仅改变显示口径，不重新取数。
import { Segmented } from 'antd';
import { useFilters } from '../../state/FiltersContext';
import type { CurrencyMode } from '../../dataModel/types';
import { FILTER_BAR_CONTROL_H } from './index';

export default function CurrencyBox() {
  const { state, actions } = useFilters();
  return (
    <Segmented
      aria-label="币种"
      value={state.currency}
      onChange={(value) => actions.set({ currency: value as CurrencyMode })}
      options={[{ label: '本币', value: 'local' }, { label: 'USD', value: 'usd' }]}
      style={{ height: FILTER_BAR_CONTROL_H }}
    />
  );
}
