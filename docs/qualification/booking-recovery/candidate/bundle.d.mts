type Layer = { forward: string, reverse: string };
export const recovery: Layer;
export const payments: (Layer & { name: string })[];
export const candidate: (Layer & { name: string })[];
export const manifest: string;
