// ============================================================
// 静态版（GitHub Pages，无服务器）账号表（2026-12-01 B0）。
//
// ⚠ 静态版只是界面门禁，不是安全边界：静态产物与内置数据对任何拿到地址的人都可下载，
//   这里的摘要也在产物里。静态版一律只读——没有任何写入口；真正的鉴权在服务器版
//   （/api/auth/*，服务端会话 Cookie）。
//
// 只存 {username, salt, sha256(salt + password), role}，不存明文密码。
// 换密码：node -e "console.log(require('crypto').createHash('sha256').update('<salt>'+'<密码>').digest('hex'))"
// ============================================================
import type { AuthRole } from './session';

export interface StaticAccount {
  username: string;
  salt: string;
  /** sha256(salt + password)，十六进制 */
  hash: string;
  role: AuthRole;
}

export const STATIC_ACCOUNTS: readonly StaticAccount[] = [
  { username: 'dickson', salt: 'pl-static-7f3a9c', hash: '8ddc2f3e94592ca976c4209f11a4a3fe78cf4afa343027458e2cf4964ce5be1d', role: 'admin' },
  { username: 'admin', salt: 'pl-static-2b81e4', hash: 'c923e3d77b3f84a74096bfaf81a52872f0139b3913f488ac870896aec3d14609', role: 'admin' },
  // 三层角色（2026-12-03）：静态版一律只读，以下账号在静态版只决定「能否看到数据管理」。
  { username: 'editor', salt: 'pl-static-5a8c17', hash: 'dc6638a87b207b53f3912ebdcb3fb862c1b7c125133f2625ad5ecd6399cf0281', role: 'operator' },
  { username: 'viewer', salt: 'pl-static-9d4e21', hash: '7b4c67a69f4f9b702785a110b2a08d330aed1b77c69f6d03a642554b327c19b4', role: 'viewer' },
  // 业务访客新增（2026-12-03 Eason）：只读看图，拒绝所有管理入口
  { username: 'priceagent@agent.com', salt: 'pl-static-4c9b12', hash: '58957ead9d22add097fb3ff2ca7146407db5b7bb3d480f19a617df8aee009397', role: 'viewer' },
  { username: 'priceagent', salt: 'pl-static-8e6f03', hash: '6631a8725e4cc952c9fc089af092055f00a4fbc16a3535831af1b4fb2309a389', role: 'viewer' },
];
