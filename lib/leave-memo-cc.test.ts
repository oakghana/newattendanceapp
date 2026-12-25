import { describe, expect, it } from "vitest"
import {
  DEFAULT_PERMANENT_LEAVE_MEMO_CC,
  buildLeaveMemoCcList,
  getAdditionalLeaveMemoCc,
  getPermanentLeaveMemoCc,
} from "./leave-memo-cc"

describe("permanent leave memo CC settings", () => {
  it("uses the current default list until a custom setting is saved", () => {
    expect(getPermanentLeaveMemoCc({})).toEqual([...DEFAULT_PERMANENT_LEAVE_MEMO_CC])
  })

  it("uses configured recipients and permits an intentionally empty list", () => {
    expect(getPermanentLeaveMemoCc({ leaveMemoPermanentCc: { recipients: ["HR Officer", "regional manager"] } }))
      .toEqual(["HR Officer", "regional manager"])
    expect(getPermanentLeaveMemoCc({ leaveMemoPermanentCc: { recipients: [] } })).toEqual([])
  })

  it("removes legacy permanent entries from saved CC and combines the active list", () => {
    const savedCc = "Managing Director\nDeputy Director-HR\nExtra recipient"
    expect(getAdditionalLeaveMemoCc(savedCc, ["Current permanent recipient"])).toEqual(["Extra recipient"])
    expect(buildLeaveMemoCcList(savedCc, ["Current permanent recipient"])).toEqual([
      "Current permanent recipient",
      "Extra recipient",
    ])
  })

  it("deduplicates recipients without changing their visible spelling", () => {
    expect(buildLeaveMemoCcList("managing director\nExtra\nextra", DEFAULT_PERMANENT_LEAVE_MEMO_CC)).toEqual([
      ...DEFAULT_PERMANENT_LEAVE_MEMO_CC,
      "Extra",
    ])
  })
})
