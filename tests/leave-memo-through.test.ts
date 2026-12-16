import { describe, expect, it } from "vitest"
import { DEFAULT_MEMO_THROUGH, normalizeMemoThrough, validateMemoThrough } from "../lib/leave-memo-through"

describe("leave memo THRO details", () => {
  it("provides the official routing defaults when an old draft has no saved section", () => {
    expect(normalizeMemoThrough(null)).toEqual(DEFAULT_MEMO_THROUGH)
  })

  it("normalizes valid values to single lines", () => {
    expect(validateMemoThrough({
      title: " HR\nOFFICER ",
      organization: " QUALITY CONTROL COMPANY LIMITED ",
      office: " HR\tOffice ",
    })).toEqual({
      title: "HR OFFICER",
      organization: "QUALITY CONTROL COMPANY LIMITED",
      office: "HR Office",
    })
  })

  it("rejects incomplete or oversized routing details", () => {
    expect(validateMemoThrough({ title: "HR OFFICER", organization: "QCC", office: "" })).toBeNull()
    expect(validateMemoThrough({ title: "T".repeat(121), organization: "QCC", office: "HR" })).toBeNull()
  })
})
