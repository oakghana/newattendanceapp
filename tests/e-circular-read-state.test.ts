import { describe, expect, it } from "vitest"
import { getFirstUnreadCircular } from "../lib/e-circular-read-state"

const circulars = [{ id: "read-1" }, { id: "read-2" }]

describe("e-circular login prompt", () => {
  it("does not prompt again when every published circular has a read receipt", () => {
    expect(getFirstUnreadCircular(circulars, ["read-1", "read-2"])).toBeNull()
  })

  it("prompts only for the first circular without a read receipt", () => {
    expect(getFirstUnreadCircular(circulars, ["read-1"])).toEqual({ id: "read-2" })
  })

  it("does not prompt when read history could not be loaded", () => {
    expect(getFirstUnreadCircular(circulars, [], false)).toBeNull()
  })
})
