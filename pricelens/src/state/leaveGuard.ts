/** 离开当前页前的确认（数据管理台有待保存修改时登记；返回 false = 留在本页）。
 *  零依赖叶子模块：供 PageContext 与 serviceMode 共用，严禁在此文件引入任何其它模块。 */
let leaveGuard: (() => boolean) | null = null;
const scopedLeaveGuards = new Set<() => boolean>();

export function setLeaveGuard(guard: (() => boolean) | null): void {
  leaveGuard = guard;
  if (guard === null) scopedLeaveGuards.clear();
}

/** 作用域级离开守卫注册（父页面与内嵌面板/弹窗可并存，卸载仅注销自身，不抹掉父页面守卫） */
export function registerLeaveGuard(guard: () => boolean): () => void {
  scopedLeaveGuards.add(guard);
  return () => {
    scopedLeaveGuards.delete(guard);
  };
}

/** 页内切换（如数据管理台分区）或刷新前同样过一次离开确认；true = 可以离开 */
export function confirmLeave(): boolean {
  if (leaveGuard && !leaveGuard()) return false;
  for (const guard of scopedLeaveGuards) {
    if (!guard()) return false;
  }
  return true;
}
