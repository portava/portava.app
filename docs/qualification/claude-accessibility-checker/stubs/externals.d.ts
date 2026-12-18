// Deliberately tiny. The checker identifies package components from the import
// declaration, not from package types, so no package is needed to run it.
interface Array<T> { length: number; [n: number]: T; map<U>(f: (v: T, i: number) => U): U[]; filter(f: (v: T) => any): T[]; }
interface ReadonlyArray<T> { length: number; [n: number]: T; map<U>(f: (v: T, i: number) => U): U[]; }
interface String { length: number; }
interface Number {}
interface Boolean {}
interface Function {}
interface CallableFunction {}
interface NewableFunction {}
interface IArguments {}
interface Object {}
interface RegExp {}
interface Promise<T> {}
type Record<K extends string | number | symbol, T> = { [P in K]: T };
type Partial<T> = { [P in keyof T]?: T[P] };
type Readonly<T> = { readonly [P in keyof T]: T[P] };
type Pick<T, K extends keyof T> = { [P in K]: T[P] };
type Exclude<T, U> = T extends U ? never : T;
type Omit<T, K extends string | number | symbol> = Pick<T, Exclude<keyof T, K>>;
