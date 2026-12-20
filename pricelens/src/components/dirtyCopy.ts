const countText = (count: number): string => count.toLocaleString('en-US');

export function pendingText(count: number, subject = '处'): string {
  return `待保存 ${countText(count)} ${subject}`;
}

export function discardPendingText(count: number, subject = '处'): string {
  return `放弃 ${countText(count)} ${subject}待保存修改？`;
}

export function pendingActionText(count: number, action: string, subject = '处'): string {
  const object = subject === '处' ? `${countText(count)} 处待保存修改` : `${countText(count)} ${subject}待保存`;
  return `有 ${object}，${action}后将丢失。确定${action}？`;
}

export function savedOnlyExportText(count: number): string {
  return `当前有 ${countText(count)} 处待保存修改，文件只含已保存数据。确定继续导出已保存版本？`;
}
