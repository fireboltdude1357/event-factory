/**
 * The screen a URL fragment names. `#/<scenarioId>` plays a level, `#/:edit`
 * starts a new level in the editor and `#/:edit/<scenarioId>` edits a copy.
 * Ids are written with encodeURIComponent, which always escapes `:`, so no
 * level id can reach the editor's prefix.
 */
export type Route = { readonly kind: "level"; readonly id: string } | { readonly kind: "edit"; readonly from: string | null }

const editPrefix = ":edit"

/** A fragment with malformed percent-encoding names no level, so it shows the level list. */
const decode = (text: string) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return ""
  }
}

export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#\/?/, "")
  if (path === editPrefix) return { kind: "edit", from: null }
  if (path.startsWith(`${editPrefix}/`)) return { kind: "edit", from: decode(path.slice(editPrefix.length + 1)) }
  return { kind: "level", id: decode(path) }
}

export function routeHash(route: Route): string {
  if (route.kind === "edit") return route.from === null ? `/${editPrefix}` : `/${editPrefix}/${encodeURIComponent(route.from)}`
  return route.id === "" ? "" : `/${encodeURIComponent(route.id)}`
}
