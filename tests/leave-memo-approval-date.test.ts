import { describe, expect, it } from "vitest"
import { resolveLeaveMemoApprovalDate } from "../lib/leave-memo-approval-date"

describe("resolveLeaveMemoApprovalDate", () => {
  it("uses the Regional Manager approval timestamp for regional leave", () => {
    expect(resolveLeaveMemoApprovalDate({
      workflowRoute: "regional",
      regionalManagerApprovedAt: "2026-12-18T12:00:00.000Z",
      hrApprovedAt: "2026-12-21T08:00:00.000Z",
      createdAt: "2026-11-01T08:00:00.000Z",
    })).toBe("2026-12-18T12:00:00.000Z")
  })

  it("uses the Managing Director final approval timestamp for manager-category leave", () => {
    expect(resolveLeaveMemoApprovalDate({
      workflowRoute: "regional",
      workflowStage: "md_approved",
      regionalManagerApprovedAt: "2026-12-18T12:00:00.000Z",
      managingDirectorApprovedAt: "2026-12-20T12:00:00.000Z",
      hrApprovedAt: "2026-12-19T12:00:00.000Z",
    })).toBe("2026-12-20T12:00:00.000Z")
  })

  it("uses the HR approval timestamp for non-regional leave", () => {
    expect(resolveLeaveMemoApprovalDate({
      workflowRoute: "nonregional",
      hrApprovedAt: "2026-12-19T12:00:00.000Z",
      createdAt: "2026-11-01T08:00:00.000Z",
    })).toBe("2026-12-19T12:00:00.000Z")
  })

  it("falls back to request creation only when no approval timestamp exists", () => {
    expect(resolveLeaveMemoApprovalDate({
      workflowRoute: "regional",
      createdAt: "2026-11-01T08:00:00.000Z",
    })).toBe("2026-11-01T08:00:00.000Z")
  })
})
