import { lazy, Suspense, type ComponentProps } from 'react';

const loadLogin = () => import('../auth/AccountLoginForm');
const Login = lazy(loadLogin);
export const prepareLogin = () => { void loadLogin().catch(() => undefined); };

export function AccountLogin(props: ComponentProps<typeof Login>) {
  return <Suspense fallback={null}><Login {...props} /></Suspense>;
}
