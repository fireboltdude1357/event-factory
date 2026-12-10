import { Result } from "effect"
import { describe, expect, it } from "vitest"
import pack from "../../../packs/order-processing/pack"
import { shelve } from "../src/core/shelf"

const outcome = (listed: Parameters<typeof shelve>[0]) =>
  shelve(listed).map(({ dir, loaded }) => (Result.isSuccess(loaded) ? `${dir}: ${loaded.success.id}` : `${dir}: ${loaded.failure.issues.map((i) => `${i.path} ${i.message}`).join("; ")}`))

describe("shelve", () => {
  it("fails only the pack whose pack.ts did not import", () => {
    expect(outcome([{ dir: "a", importError: "Error: boom" }, { dir: "b", pack }])).toEqual(["a: pack.ts Error: boom", `b: ${pack.id}`])
  })

  it("fails a pack with the empty id, which names the shelf", () => {
    expect(outcome([{ dir: "a", pack: { ...pack, id: "" } }, { dir: "b", pack }])).toEqual(["a: id pack id must not be empty, because the empty id names the shelf", `b: ${pack.id}`])
  })

  it("lets a solo pack have the empty id, since there is no shelf", () => {
    const [only] = shelve([{ dir: "a", pack: { ...pack, id: "" } }], true)
    expect(only !== undefined && Result.isSuccess(only.loaded)).toBe(true)
  })

  it("fails every later pack that repeats an id", () => {
    expect(outcome([{ dir: "a", pack }, { dir: "b", pack }, { dir: "c", pack }])).toEqual([
      `a: ${pack.id}`,
      `b: id pack id "${pack.id}" is already used by packs/a`,
      `c: id pack id "${pack.id}" is already used by packs/a`,
    ])
  })
})
