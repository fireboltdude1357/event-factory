import { existsSync, readdirSync } from "node:fs"
import path from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, searchForWorkspaceRoot, type Plugin } from "vite"

const repoRoot = path.resolve(import.meta.dirname, "../..")
const packsRoot = path.join(repoRoot, "packs")
const named = process.env.EVENT_FACTORY_PACK
/** EVENT_FACTORY_PACK names one pack, which may live outside the repo. Without it, every directory of packs/ that has a pack.ts, in name order. */
const packDirs = named
  ? [path.resolve(repoRoot, named)]
  : readdirSync(packsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(path.join(packsRoot, entry.name, "pack.ts")))
      .map((entry) => path.join(packsRoot, entry.name))
      .sort()
const virtualId = "virtual:pack"
const resolvedVirtualId = `\0${virtualId}`

// `import packs, { solo } from "virtual:pack"` lists each pack's directory name
// and the default export of its pack.ts. `solo` is true when EVENT_FACTORY_PACK
// chose the pack, and the app then opens it with no shelf.
function packPlugin(): Plugin {
  const source = [
    ...packDirs.map((dir, i) => `import pack${i} from ${JSON.stringify(path.join(dir, "pack.ts"))}`),
    `export default [${packDirs.map((dir, i) => `{ dir: ${JSON.stringify(path.basename(dir))}, pack: pack${i} }`).join(", ")}]`,
    `export const solo = ${named !== undefined}`,
  ].join("\n")
  return {
    name: "event-factory-pack",
    resolveId: (id) => (id === virtualId ? resolvedVirtualId : undefined),
    load: (id) => (id === resolvedVirtualId ? source : undefined),
  }
}

export default defineConfig({
  plugins: [packPlugin(), react(), tailwindcss()],
  // A pack outside the repo still gets this app's copy of the engine.
  resolve: { dedupe: ["@event-factory/engine", "effect"] },
  server: { fs: { allow: [searchForWorkspaceRoot(process.cwd()), ...packDirs] } },
})
