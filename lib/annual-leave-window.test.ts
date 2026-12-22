import { describe, expect, it } from "vitest"
import {
  getAnnualLeaveWindowState,
  isAnnualLeaveSubmissionAllowed,
} from "./annual-leave-window"
import { resolveAnnualLeaveAdviceYear } from "./leave-planning"

const closedSettings = {
  annualLeaveSubmissionWindow2027: { isOpen: false },
}

const openSettings = {
  annualLeaveSubmissionWindow2027: { isOpen: true },
}

describe("annual leave advice year", () => {
  it("uses the leave start year instead of a stale stored period", () => {
    expect(resolveAnnualLeaveAdviceYear("2027-01-06", "2026", 2028)).toBe("2027")
  })

  it("falls back to the stored leave period, then the upcoming annual year", () => {
    expect(resolveAnnualLeaveAdviceYear(undefined, "2027/2028", 2029)).toBe("2027")
    expect(resolveAnnualLeaveAdviceYear(undefined, undefined, 2027)).toBe("2027")
  })
})

describe("2027 annual leave submission window", () => {
  it("keeps the regular window open through the December 14 deadline", () => {
    const beforeDeadline = new Date("2026-12-14T18:00:00.000Z")
    expect(getAnnualLeaveWindowState({}, beforeDeadline).isOpen).toBe(true)
    expect(isAnnualLeaveSubmissionAllowed({}, "2027", "2027-03-01", beforeDeadline)).toBe(true)
  })

  it("closes new 2027 annual submissions after the deadline unless reopened by admin", () => {
    const afterDeadline = new Date("2026-12-15T00:00:00.000Z")
    expect(getAnnualLeaveWindowState(closedSettings, afterDeadline).isOpen).toBe(false)
    expect(isAnnualLeaveSubmissionAllowed(closedSettings, "2027", "2027-03-01", afterDeadline)).toBe(false)
    expect(isAnnualLeaveSubmissionAllowed(openSettings, "2027", "2027-03-01", afterDeadline)).toBe(true)
  })

  it("does not affect annual leave for another leave year", () => {
    const afterDeadline = new Date("2026-12-15T00:00:00.000Z")
    expect(isAnnualLeaveSubmissionAllowed(closedSettings, "2028", "2028-03-01", afterDeadline)).toBe(true)
  })

  it("uses the selected 2027 start date when a legacy form has a different period label", () => {
    const afterDeadline = new Date("2026-12-15T00:00:00.000Z")
    expect(isAnnualLeaveSubmissionAllowed(closedSettings, "2026", "2027-01-02", afterDeadline)).toBe(false)
    expect(isAnnualLeaveSubmissionAllowed(openSettings, "2026", "2027-01-02", afterDeadline)).toBe(true)
  })
})
