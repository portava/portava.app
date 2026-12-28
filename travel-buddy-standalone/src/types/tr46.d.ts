/** tr46 3.0.0 ships JavaScript only. This is the scoped API the browser uses. */
declare module 'tr46' {
  export interface ToASCIIOptions {
    checkHyphens?: boolean;
    checkBidi?: boolean;
    checkJoiners?: boolean;
    useSTD3ASCIIRules?: boolean;
    verifyDNSLength?: boolean;
    processingOption?: 'transitional' | 'nontransitional';
  }

  /** Returns a case-folded ASCII hostname, or null when validation fails. */
  export function toASCII(domainName: string, options?: ToASCIIOptions): string | null;
}
