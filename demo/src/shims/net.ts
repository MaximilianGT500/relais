import { isIp4, shortIp6 } from '@shared/records.ts'

export const isIPv4 = isIp4
export const isIPv6 = (value: string) => shortIp6(value) !== null
export const isIP = (value: string) => (isIPv4(value) ? 4 : isIPv6(value) ? 6 : 0)
