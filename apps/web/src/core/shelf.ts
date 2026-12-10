import { loadPack, PackInvalid, type Pack } from "@event-factory/engine"
import { Effect, Result } from "effect"

/** A pack as `virtual:pack` lists it: the default export of its pack.ts, or why that file failed to import. */
export type Listed = { readonly dir: string; readonly pack: unknown } | { readonly dir: string; readonly importError: string }

/** One pack on the shelf, decoded on its own so a broken pack shows its issues on its own card while the others play. */
export type Shelved = { readonly dir: string; readonly loaded: Result.Result<Pack, PackInvalid> }

const invalid = (path: string, message: string) => Result.fail(new PackInvalid({ issues: [{ path, message }] }))

/**
 * Decodes each listed pack. On the shelf, routes and progress key on the pack
 * id, so the empty id, which names the shelf itself, fails, and so does an id
 * an earlier directory took. A solo pack has no shelf, so any id it has is fine.
 */
export function shelve(listed: readonly Listed[], solo = false): readonly Shelved[] {
  const owners = new Map<string, string>()
  return listed.map((entry): Shelved => {
    const { dir } = entry
    const loaded = "importError" in entry ? invalid("pack.ts", entry.importError) : Effect.runSync(Effect.result(loadPack(entry.pack)))
    if (Result.isFailure(loaded) || solo) return { dir, loaded }
    const { id } = loaded.success
    if (id === "") return { dir, loaded: invalid("id", "pack id must not be empty, because the empty id names the shelf") }
    const owner = owners.get(id)
    if (owner !== undefined) return { dir, loaded: invalid("id", `pack id "${id}" is already used by packs/${owner}`) }
    owners.set(id, dir)
    return { dir, loaded }
  })
}
