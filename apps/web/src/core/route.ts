/**
 * The screen a URL fragment names within one pack. `#/<scenarioId>` plays a
 * level, `#/<scenarioId>/endless` plays its endless run, `#/:edit` starts a new
 * level in the editor and `#/:edit/<scenarioId>` edits a copy. Ids are written with encodeURIComponent, which always escapes
 * `:`, so no level id can reach the editor's prefix.
 */
export type Route =
  | { readonly kind: "level"; readonly id: string }
  | { readonly kind: "endless"; readonly id: string }
  | { readonly kind: "edit"; readonly from: string | null }

const editPrefix = ":edit"
const endlessSuffix = "/endless"

/** A fragment with malformed percent-encoding names no level, so it shows the level list. */
const decode = (text: string) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return ""
  }
}

function parsePath(path: string): Route {
  if (path === editPrefix) return { kind: "edit", from: null }
  if (path.startsWith(`${editPrefix}/`)) return { kind: "edit", from: decode(path.slice(editPrefix.length + 1)) }
  const id = path.slice(0, -endlessSuffix.length)
  if (path.endsWith(endlessSuffix) && id !== "" && !id.includes("/")) return { kind: "endless", id: decode(id) }
  return { kind: "level", id: decode(path) }
}

export const parseRoute = (hash: string): Route => parsePath(hash.replace(/^#\/?/, ""))

export function routeHash(route: Route): string {
  if (route.kind === "edit") return route.from === null ? `/${editPrefix}` : `/${editPrefix}/${encodeURIComponent(route.from)}`
  if (route.kind === "endless") return `/${encodeURIComponent(route.id)}${endlessSuffix}`
  return route.id === "" ? "" : `/${encodeURIComponent(route.id)}`
}
