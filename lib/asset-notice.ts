/**
 * A one-time message carried to the next asset page, such as "Released 1
 * device license: AutoCAD (Autodesk)" after an asset is retired (from the
 * edit page) or deleted (shown on the list). Kept in sessionStorage for this
 * tab only, read once.
 */
const key = (where: string) => `aegis.asset-notice.${where}`

export function setAssetNotice(where: string, message: string): void {
  try { sessionStorage.setItem(key(where), message) } catch { /* storage off: the change still happened */ }
}

export function takeAssetNotice(where: string): string {
  try {
    const message = sessionStorage.getItem(key(where)) ?? ''
    sessionStorage.removeItem(key(where))
    return message
  } catch {
    return ''
  }
}
