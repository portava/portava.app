const router = { push: (_: string) => undefined };
export const notARouter = () => router.push('/nowhere-local');
export const list: string[] = []; export const arrayPush = () => list.push('/nowhere-array');
