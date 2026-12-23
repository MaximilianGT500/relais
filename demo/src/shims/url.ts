export function domainToASCII(value: string): string {
  try {
    return new URL(`http://${value}`).hostname
  } catch {
    return ''
  }
}
