import { describe, expect, it } from "vitest"
import { parseRoute, parseShelfRoute, routeHash, shelfHash, type Route, type ShelfRoute } from "../src/core/route"

const roundTrip = (route: Route) => parseRoute(`#${routeHash(route)}`)
const shelfRoundTrip = (route: ShelfRoute) => parseShelfRoute(`#${shelfHash(route)}`)

describe("routes", () => {
  it("opens a level whose id looks like the editor's", () => {
    for (const id of ["edit", "edit/x", ":edit", ":edit/x"]) expect(roundTrip({ kind: "level", id })).toEqual({ kind: "level", id })
  })

  it("opens a level's endless run, whatever the level's id", () => {
    for (const id of ["sale-day", "endless", "a/endless", ":edit"]) expect(roundTrip({ kind: "endless", id })).toEqual({ kind: "endless", id })
    expect(parseRoute("#/sale-day/endless")).toEqual({ kind: "endless", id: "sale-day" })
    expect(parseRoute("#/endless")).toEqual({ kind: "level", id: "endless" })
  })

  it("opens the editor on a new level or a copy of any level", () => {
    expect(roundTrip({ kind: "edit", from: null })).toEqual({ kind: "edit", from: null })
    for (const from of ["hello-event", "edit", "a/b"]) expect(roundTrip({ kind: "edit", from })).toEqual({ kind: "edit", from })
  })
})

describe("shelf routes", () => {
  it("carries the pack id in front of every screen of that pack", () => {
    const screens: Route[] = [{ kind: "level", id: "" }, { kind: "level", id: "a/b" }, { kind: "endless", id: "a/b" }, { kind: "edit", from: null }, { kind: "edit", from: ":edit" }]
    for (const pack of ["order-processing", "a/b", ":edit"]) for (const route of screens) expect(shelfRoundTrip({ pack, route })).toEqual({ pack, route })
  })

  it("names the shelf with no pack and the level list with a bare pack", () => {
    expect(parseShelfRoute("")).toEqual({ pack: "", route: { kind: "level", id: "" } })
    expect(parseShelfRoute("#/")).toEqual({ pack: "", route: { kind: "level", id: "" } })
    expect(parseShelfRoute("#/x")).toEqual({ pack: "x", route: { kind: "level", id: "" } })
    expect(parseShelfRoute("#/%E0/y")).toEqual({ pack: "", route: { kind: "level", id: "y" } })
    expect(parseShelfRoute("#/order-processing/sale-day/endless")).toEqual({ pack: "order-processing", route: { kind: "endless", id: "sale-day" } })
  })
})
