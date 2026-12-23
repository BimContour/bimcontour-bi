function unavailable(){throw new Error('Source disabled in this build')}
export class TanglError extends Error {}
export const requestJson=unavailable,fetchMetaModelsList=unavailable,fetchColumnNames=unavailable,fetchTable=unavailable
export function stripColumnPrefix(name){return String(name||'').replace(/^Meta\.Element\./,'')}
