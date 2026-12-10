import { describe, expect, it } from "vitest"
import { parseRoute, routeHash, type Route } from "../src/core/route"

const roundTrip = (route: Route) => parseRoute(`#${routeHash(route)}`)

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
