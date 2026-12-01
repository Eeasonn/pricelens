// 静态模式价格主表还原：数据包 color（次要配置非空值「 · 」连接）拆回 网络制式 / 材质 两列
import { describe, expect, it } from 'vitest';
import { splitMinor } from '../adminApi';

describe('splitMinor', () => {
  it('两段 = 网络制式 · 材质；单段按取值判断归哪列；空 / — = 两列皆空', () => {
    expect(splitMinor('蓝牙 · aluminium')).toEqual({ 网络制式: '蓝牙', 材质: 'aluminium' });
    expect(splitMinor('LTE')).toEqual({ 网络制式: 'LTE', 材质: '' });
    expect(splitMinor('WiFi')).toEqual({ 网络制式: 'WiFi', 材质: '' });
    expect(splitMinor('titanium')).toEqual({ 网络制式: '', 材质: 'titanium' });
    expect(splitMinor('—')).toEqual({ 网络制式: '', 材质: '' });
    expect(splitMinor('')).toEqual({ 网络制式: '', 材质: '' });
  });
});
