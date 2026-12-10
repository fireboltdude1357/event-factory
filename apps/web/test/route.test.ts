import { describe, expect, it } from "vitest"
import { parseRoute, routeHash, type Route } from "../src/core/route"

const roundTrip = (route: Route) => parseRoute(`#${routeHash(route)}`)

describe("routes", () => {
  it("opens a level whose id looks like the editor's", () => {
    for (const id of ["edit", "edit/x", ":edit", ":edit/x"]) expect(roundTrip({ kind: "level", id })).toEqual({ kind: "level", id })
  })

  it("opens the editor on a new level or a copy of any level", () => {
    expect(roundTrip({ kind: "edit", from: null })).toEqual({ kind: "edit", from: null })
    for (const from of ["hello-event", "edit", "a/b"]) expect(roundTrip({ kind: "edit", from })).toEqual({ kind: "edit", from })
  })
})
