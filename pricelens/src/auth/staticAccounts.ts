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
];
