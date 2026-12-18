// Minimal offline type stubs. Written for nav-check only, so array callbacks,
// promises and React hooks carry types through the symbol tracer.
// They are not the real TypeScript, React or Expo declarations.
interface Object { toString(): string }
interface Function { apply(a: any, b?: any): any; call(a: any, ...b: any[]): any; bind(a: any, ...b: any[]): any }
interface CallableFunction extends Function {}
interface NewableFunction extends Function {}
interface IArguments { [i: number]: any; length: number }
interface Boolean {}
interface Number { toString(r?: number): string; toFixed(n?: number): string }
interface RegExp { test(s: string): boolean; exec(s: string): (string[] & { index: number }) | null }
interface Symbol {}
interface Date { toISOString(): string; getTime(): number }
interface Error { name: string; message: string }
interface String {
  readonly length: number; [i: number]: string;
  trim(): string; toLowerCase(): string; toUpperCase(): string; replace(a: any, b: any): string; replaceAll(a: any, b: any): string;
  slice(a?: number, b?: number): string; substring(a: number, b?: number): string; startsWith(a: string): boolean; endsWith(a: string): boolean;
  includes(a: string): boolean; split(a: any, n?: number): string[]; indexOf(a: string): number; charAt(i: number): string; concat(...a: string[]): string; match(r: any): string[] | null;
}
interface ReadonlyArray<T> {
  readonly length: number; readonly [n: number]: T;
  map<U>(cb: (v: T, i: number, a: readonly T[]) => U): U[];
  flatMap<U>(cb: (v: T, i: number, a: readonly T[]) => U | readonly U[]): U[];
  forEach(cb: (v: T, i: number, a: readonly T[]) => void): void;
  filter(cb: (v: T, i: number, a: readonly T[]) => any): T[];
  find(cb: (v: T, i: number, a: readonly T[]) => any): T | undefined;
  findIndex(cb: (v: T, i: number, a: readonly T[]) => any): number;
  some(cb: (v: T, i: number) => any): boolean; every(cb: (v: T, i: number) => any): boolean;
  slice(a?: number, b?: number): T[]; concat(...a: any[]): T[]; join(s?: string): string; includes(v: any): boolean; indexOf(v: any): number;
  reduce<U>(cb: (p: U, v: T, i: number) => U, init: U): U; at(i: number): T | undefined;
}
interface Array<T> extends ReadonlyArray<T> { [n: number]: T; length: number; push(...a: T[]): number; pop(): T | undefined; sort(cb?: (a: T, b: T) => number): T[]; reverse(): T[]; splice(a: number, b?: number, ...c: T[]): T[]; unshift(...a: T[]): number; shift(): T | undefined }
interface ReadonlyMap<K, V> { get(k: K): V | undefined; has(k: K): boolean; forEach(cb: (v: V, k: K) => void): void; readonly size: number }
interface Map<K, V> extends ReadonlyMap<K, V> { set(k: K, v: V): this; delete(k: K): boolean; clear(): void }
interface ReadonlySet<T> { has(v: T): boolean; readonly size: number }
interface Set<T> extends ReadonlySet<T> { add(v: T): this; delete(v: T): boolean; clear(): void }
interface PromiseLike<T> { then<R = T, E = never>(a?: ((v: T) => R | PromiseLike<R>) | null, b?: ((e: any) => E | PromiseLike<E>) | null): PromiseLike<R | E> }
interface Promise<T> { then<R = T, E = never>(a?: ((v: T) => R | PromiseLike<R>) | null, b?: ((e: any) => E | PromiseLike<E>) | null): Promise<R | E>; catch<E = never>(b?: ((e: any) => E | PromiseLike<E>) | null): Promise<T | E>; finally(cb?: () => void): Promise<T> }
interface PromiseConstructor { new <T>(cb: (res: (v: T | PromiseLike<T>) => void, rej: (e?: any) => void) => void): Promise<T>; resolve<T>(v: T): Promise<T>; all(v: any): Promise<any> }
declare var Promise: PromiseConstructor;
type Awaited<T> = T extends null | undefined ? T : T extends object & { then(onfulfilled: infer F, ...args: infer _): any } ? F extends (value: infer V, ...args: infer _) => any ? Awaited<V> : never : T;
type Partial<T> = { [P in keyof T]?: T[P] };
type Required<T> = { [P in keyof T]-?: T[P] };
type Readonly<T> = { readonly [P in keyof T]: T[P] };
type Pick<T, K extends keyof T> = { [P in K]: T[P] };
type Record<K extends keyof any, T> = { [P in K]: T };
type Exclude<T, U> = T extends U ? never : T;
type Extract<T, U> = T extends U ? T : never;
type Omit<T, K extends keyof any> = Pick<T, Exclude<keyof T, K>>;
type NonNullable<T> = T & {};
type Parameters<T extends (...a: any) => any> = T extends (...a: infer P) => any ? P : never;
type ReturnType<T extends (...a: any) => any> = T extends (...a: any) => infer R ? R : any;
declare function encodeURIComponent(s: any): string;
declare function decodeURIComponent(s: string): string;
declare function encodeURI(s: string): string;
declare function setTimeout(cb: (...a: any[]) => void, ms?: number, ...a: any[]): any;
declare var process: any; declare var console: any; declare var JSON: any; declare var Math: any; declare var Object: any; declare var Array: any; declare var Date: any; declare var String: any; declare var __DEV__: boolean;

declare namespace JSX {
  interface Element { type: any; props: any; key: any }
  interface ElementClass { render(): any }
  interface ElementAttributesProperty { props: {} }
  interface ElementChildrenAttribute { children: {} }
  interface IntrinsicAttributes { key?: any }
  interface IntrinsicElements { [k: string]: any }
}
declare module 'react' {
  export type ReactNode = any; export type ReactElement<P = any> = JSX.Element; export type ComponentType<P = any> = (p: P) => any; export type ElementType = any;
  export type Dispatch<A> = (v: A) => void; export type SetStateAction<S> = S | ((p: S) => S);
  export type FC<P = {}> = (p: P) => any; export type ReactElementType = any; export type CSSProperties = any;
  export interface RefObject<T> { current: T } export interface MutableRefObject<T> { current: T }
  export type ComponentProps<T> = any; export type PropsWithChildren<P = {}> = P & { children?: any };
  export function useState<S>(i: S | (() => S)): [S, Dispatch<SetStateAction<S>>]; export function useState<S = undefined>(): [S | undefined, Dispatch<SetStateAction<S | undefined>>];
  export function useCallback<T>(f: T, d: any): T; export function useMemo<T>(f: () => T, d: any): T;
  export function useRef<T>(i: T): MutableRefObject<T>; export function useRef<T = undefined>(): MutableRefObject<T | undefined>;
  export function useEffect(f: () => any, d?: any): void; export function useLayoutEffect(f: () => any, d?: any): void;
  export function useContext<T>(c: { __t: T }): T; export function createContext<T>(v: T): { __t: T; Provider: any; Consumer: any };
  export function useReducer(r: any, i: any, f?: any): [any, any]; export function memo<T>(c: T, eq?: any): T;
  export function forwardRef<R, P>(f: (p: P, r: any) => any): (p: P & { ref?: any }) => any; export function lazy(f: any): any;
  export const Fragment: any; export const Component: any; export const Children: any; export const Suspense: any; export function useId(): string; export function useSyncExternalStore(...a: any[]): any;
  const React: typeof import('react'); export default React;
}
