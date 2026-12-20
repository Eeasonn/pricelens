// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { rowConfig } from '../../../dataModel/productConfig';
import { OPS_INDUSTRY_COLUMNS, readOpsSpecInput } from '../../ops/opsConfig';
import { compKeyOf, compsToRows, mainRowsOf } from '../BenchmarkPage';
import ProductConfigFields, { fieldsForIndustry } from '../ProductConfigFields';

afterEach(cleanup);

describe('管理台与运营台按相同产业口径编辑', () => {
  it('对标的主品和竞品字段可各自跨过空位，保存不串色', () => {
    const old = { brand: 'A', model: 'M', cat1: '256GB', cat2: '' };
    const comp = { ...old, cat3: '柔光屏', cat5: 'Gold', romram: '', usd: null };
    expect(compKeyOf(old)).toBe(['A', 'M', '256GB', ''].join('\u001f'));
    expect(compKeyOf(comp)).not.toBe(compKeyOf({ ...comp, cat5: '' }));
    expect(compKeyOf({ ...old, cat3: 'Gold' })).not.toBe(compKeyOf({ ...old, cat5: 'Gold' }));
    const rows = compsToRows('SA', 'B', 'Pad', '256GB', 'WiFi', [comp], '纳米玻璃', '', 'White');
    expect(rowConfig(rows[0], '竞品')).toEqual(['256GB', '', '柔光屏', '', 'Gold']);
    expect(mainRowsOf(rows, 'SA', 'B', 'Pad', '256GB', 'WiFi', '纳米玻璃', '', 'White')).toHaveLength(1);
    expect(mainRowsOf(rows, 'SA', 'B', 'Pad', '256GB', 'WiFi', '纳米玻璃')).toHaveLength(0);
    expect(mainRowsOf(rows, 'SA', 'B', 'Pad', '256GB', 'WiFi', '', '', 'White')).toHaveLength(0);
  });

  it.each([
    ['手机', ['配置1', '配置2', '配置5']], ['平板', ['配置1', '配置2', '配置3', '配置5']],
    ['穿戴', ['配置1', '配置2', '配置3', '配置5']], ['PC', ['配置1', '配置2', '配置5']],
    ['音频', ['配置5']], ['IoT', ['配置5']],
  ] as const)('%s 仅展示对应输入项，特殊颜色回填第五列', (industry, slots) => {
    expect(fieldsForIndustry(industry).map((f) => f.slot)).toEqual(slots);
    const onChange = vi.fn();
    render(<ProductConfigFields industry={industry} values={{}} suggestions={[]} onChange={onChange} />);
    expect(screen.queryByLabelText('配置4')).toBeNull();
    fireEvent.change(screen.getByLabelText('配置5'), { target: { value: 'Gold' } });
    expect(onChange).toHaveBeenCalledWith('配置5', 'Gold');
  });

  it('4G、5G 不会被识别成容量，4GB 内存正常保留', () => {
    const [memory, network] = OPS_INDUSTRY_COLUMNS.手机;
    for (const text of ['4G', '5G', '5G + 128GB']) expect(readOpsSpecInput(memory, text).error).toBeTruthy();
    expect(readOpsSpecInput(memory, '4GB + 128GB').value).toBe('4+128GB');
    expect(readOpsSpecInput(network, '5g').value).toBe('5G');
    expect(readOpsSpecInput(network, '').value).toBe('');
  });
});
