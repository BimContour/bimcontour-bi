function unavailable(){throw new Error('Source disabled in this build')}
export class TokenError extends Error {}
export function getTokenInfo(){return {valid:false,companyId:null}}
export const readToken=unavailable, requireToken=unavailable, decodeJwt=unavailable, normalizeCompanyIds=unavailable, isUnsetGuid=unavailable
