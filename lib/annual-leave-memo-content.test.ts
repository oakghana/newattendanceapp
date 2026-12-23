import { describe, expect, it } from "vitest"
import { annualLeaveAdviceBody, annualLeaveAdviceSubject, normalizeAnnualLeaveMemoContent, syncAnnualLeaveMemoDates } from "./annual-leave-memo-content"

describe("annual leave memo content", () => {
  it("builds the official subject and policy paragraph for the requested leave year", () => {
    expect(annualLeaveAdviceSubject("2027")).toBe("ANNUAL LEAVE ADVICE FOR 2027")
    expect(annualLeaveAdviceBody("2027")).toContain("in respect of the year January to December 2027.")
  })

  it("replaces legacy application wording with the official annual advice wording", () => {
    const memo = normalizeAnnualLeaveMemoContent(
      "2027",
      "APPLICATION FOR ANNUAL LEAVE",
      "We refer to your application dated 14 December 2026 and approve your annual leave.",
    )
    expect(memo).toEqual({ subject: annualLeaveAdviceSubject("2027"), body: annualLeaveAdviceBody("2027") })
  })

  it("preserves edited wording while synchronizing the displayed year", () => {
    const memo = normalizeAnnualLeaveMemoContent(
      "2027",
      "ANNUAL LEAVE ADVICE FOR 2026 — REVISED",
      "Approval is granted in respect of the year January to December 2026.\n\nAdditional approved details.",
    )
    expect(memo.subject).toBe("ANNUAL LEAVE ADVICE FOR 2027 — REVISED")
    expect(memo.body).toContain("January to December 2027")
    expect(memo.body).toContain("Additional approved details.")
  })

  it("synchronizes saved date and day values for both preview and final output", () => {
    const body = "The approved annual leave period is from 17 November 2026 to 11 January 2027.\n\nYou are to resume duty on 12 January 2027.\n\nThe approved period covers 40 working day(s)."
    const synced = syncAnnualLeaveMemoDates(body, {
      leave_start_date: "18/11/2027",
      leave_end_date: "12/01/2028",
      return_to_work_date: "13/01/2028",
      approved_days: 41,
    })
    expect(synced).toContain("from 18/11/2027 to 12/01/2028")
    expect(synced).toContain("resume duty on 13/01/2028")
    expect(synced).toContain("covers 41 working day(s)")
  })
})
