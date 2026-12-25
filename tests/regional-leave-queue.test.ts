import { describe, expect, it } from "vitest"
import {
  getSavedRegionalReference,
  isRegionalAnnualApprovedReview,
  isRegionalAnnualAwaitingHrReference,
  isRegionalAnnualMissingReferenceReview,
  isRegionalAnnualReadyForApproval,
  isRegionalManagerApprovalStageOpen,
  isRegionalManagerApprovalWindowOpen,
  getRegionalManagerApprovalOpensOn,
  isRegionalManagerMemoTableSourceCurrent,
  isRegionalManagerForwardedRequest,
} from "../lib/regional-leave-queue"

describe("regional annual leave queue stages", () => {
  it("uses either saved reference field but never invents one", () => {
    expect(getSavedRegionalReference({ memo_reference: "  REG-2027-005  " })).toBe("REG-2027-005")
    expect(getSavedRegionalReference({ reference_number: "REG-2027-006" })).toBe("REG-2027-006")
    expect(getSavedRegionalReference({ memo_reference: "  " })).toBe("")
    expect(getSavedRegionalReference({ memo_reference: "Not Recorded" })).toBe("")
    expect(getSavedRegionalReference({ memo_reference: "N/A", reference_number: "REG-2027-007" })).toBe("REG-2027-007")
    expect(getSavedRegionalReference({ reference_number: "N/A" })).toBe("")
  })
  it("recognizes forwarded annual requests as ready for the assigned manager", () => {
    const review = {
      decision: "pending",
      leave_plan_request: {
        leave_type_key: "annual",
        workflow_route: "regional",
        status: "pending_regional_manager_approval",
        workflow_stage: "pending_regional_manager_approval",
        memo_reference: "REG-2027-005",
      },
    }

    expect(isRegionalManagerForwardedRequest(review)).toBe(true)
    expect(isRegionalAnnualReadyForApproval(review)).toBe(true)
  })

  it("uses a resolved regional route hint for legacy rows without workflow_route", () => {
    const request = { status: "pending_regional_manager_approval" }
    expect(isRegionalManagerForwardedRequest(request, "regional")).toBe(true)
    expect(isRegionalManagerForwardedRequest(request, "nonregional")).toBe(false)
  })

  it("treats status as authoritative when the saved workflow stage is stale", () => {
    const request = {
      leave_type_key: "annual_leave",
      workflow_route: "regional",
      status: "pending_regional_manager_approval",
      workflow_stage: "regional_hr_review",
      memo_reference: "REG-2027-006",
    }

    expect(isRegionalManagerForwardedRequest(request)).toBe(true)
    expect(isRegionalAnnualReadyForApproval(request)).toBe(true)
  })

  it("uses the manager workflow stage to recover a stale HR status", () => {
    const request = {
      leave_type_key: "annual",
      workflow_route: "regional",
      status: "pending_regional_hr_review",
      workflow_stage: "pending_regional_manager_approval",
      memo_reference: "REG-2027-007",
    }

    expect(isRegionalManagerForwardedRequest(request)).toBe(true)
    expect(isRegionalAnnualReadyForApproval(request)).toBe(true)
  })

  it("keeps manager-requested regional annual corrections in the forwarded HR-edit queue", () => {
    const request = {
      leave_type_key: "annual",
      workflow_route: "regional",
      workflow_stage: "pending_regional_manager_approval",
      status: "hod_changes_requested",
      hod_decision: "changes_requested",
    }

    expect(isRegionalManagerForwardedRequest(request)).toBe(true)
    expect(isRegionalAnnualMissingReferenceReview(request)).toBe(true)
    expect(isRegionalAnnualReadyForApproval(request)).toBe(false)
  })

  it("routes forwarded annual requests without a saved reference to the missing-reference tab", () => {
    const request = {
      leave_type_key: "annual",
      workflow_route: "regional",
      status: "pending_regional_manager_approval",
      workflow_stage: "pending_regional_manager_approval",
      memo_reference: "N/A",
    }

    expect(isRegionalAnnualMissingReferenceReview(request)).toBe(true)
    expect(isRegionalAnnualReadyForApproval(request)).toBe(false)
  })

  it("surfaces annual requests awaiting Regional HR reference without making them ready", () => {
    const request = {
      leave_type_key: "annual",
      workflow_route: "regional",
      status: "pending_regional_hr_review",
      workflow_stage: "regional_hr_review",
      memo_reference: null,
    }

    expect(isRegionalAnnualAwaitingHrReference(request)).toBe(true)
    expect(isRegionalAnnualMissingReferenceReview(request)).toBe(false)
    expect(isRegionalAnnualReadyForApproval(request)).toBe(false)
  })

  it("does not surface HR-stage requests when a reference is already recorded", () => {
    const request = {
      leave_type_key: "annual",
      workflow_route: "regional",
      status: "pending_regional_hr_review",
      workflow_stage: "regional_hr_review",
      memo_reference: "REG-2027-019",
    }

    expect(isRegionalAnnualAwaitingHrReference(request)).toBe(false)
    expect(isRegionalAnnualReadyForApproval(request)).toBe(false)
  })

  it("does not list HR-stage requests as forwarded or ready", () => {
    const request = {
      leave_type_key: "annual",
      workflow_route: "regional",
      status: "pending_regional_hr_review",
      workflow_stage: "regional_hr_review",
    }

    expect(isRegionalManagerForwardedRequest(request)).toBe(false)
    expect(isRegionalAnnualReadyForApproval(request)).toBe(false)
  })

  it("keeps an approved request in forwarded history but out of the ready queue", () => {
    const request = {
      leave_type_key: "annual",
      workflow_route: "regional",
      status: "approved",
      workflow_stage: "completed",
      regional_manager_approved_at: "2026-12-10T12:00:00.000Z",
    }

    expect(isRegionalManagerForwardedRequest(request)).toBe(true)
    expect(isRegionalAnnualReadyForApproval(request)).toBe(false)
  })

  it("includes final manager-approved annual leave in the approved review tab", () => {
    const review = {
      decision: "approved",
      leave_plan_request: {
        leave_type_key: "annual",
        workflow_route: "regional",
        status: "approved",
        regional_manager_id: "manager-1",
        regional_manager_approved_at: "2026-12-10T12:00:00.000Z",
      },
    }

    expect(isRegionalAnnualApprovedReview(review)).toBe(true)
    expect(isRegionalAnnualReadyForApproval(review)).toBe(false)
  })

  it("reopens the approval stage based on the current request state, not stale review rows", () => {
    const staleReview = {
      decision: "approved",
      leave_plan_request: {
        leave_type_key: "annual",
        workflow_route: "regional",
        status: "pending_regional_manager_approval",
        workflow_stage: "pending_regional_manager_approval",
        hod_decision: null,
      },
    }

    expect(isRegionalManagerApprovalStageOpen(staleReview)).toBe(true)
    expect(isRegionalManagerForwardedRequest(staleReview)).toBe(true)
  })

  it("opens annual manager actions only when leave starts within two calendar months", () => {
    const today = new Date(2026, 11, 16)
    const request = {
      leave_type_key: "annual",
      workflow_route: "regional",
      status: "pending_regional_manager_approval",
      preferred_start_date: "2027-01-29",
    }
    const laterRequest = { ...request, preferred_start_date: "2027-03-29" }

    expect(isRegionalManagerApprovalWindowOpen(request, today)).toBe(true)
    expect(isRegionalManagerApprovalWindowOpen(laterRequest, today)).toBe(false)
    expect(getRegionalManagerApprovalOpensOn(laterRequest)).toBe("2027-01-29")
  })

  it("ignores an obsolete memo table window after Regional HR changes the dates", () => {
    const today = new Date(2026, 11, 16)
    const request = {
      leave_type_key: "annual",
      workflow_route: "regional",
      status: "pending_regional_manager_approval",
      adjusted_start_date: "2027-03-29",
      adjusted_end_date: "2027-05-21",
      adjustment_breakdown: {
        regional_manager_memo_table: {
          start_date: "2027-01-29",
          end_date: "2027-03-17",
          source_start_date: "2027-01-29",
          source_end_date: "2027-03-17",
        },
      },
    }

    expect(isRegionalManagerMemoTableSourceCurrent(request)).toBe(false)
    expect(isRegionalManagerApprovalWindowOpen(request, today)).toBe(false)
  })

  it("supports manager notification rows with legacy leave date fields", () => {
    const today = new Date(2026, 11, 16)
    expect(isRegionalManagerApprovalWindowOpen({
      workflow_route: "regional",
      leave_type: "Annual",
      start_date: "2027-01-29",
    }, today)).toBe(true)
    expect(isRegionalManagerApprovalWindowOpen({
      workflow_route: "regional",
      leave_type: "Annual",
      start_date: "2027-03-29",
    }, today)).toBe(false)
  })

  it("keeps past or invalid annual start dates outside the approval window", () => {
    const today = new Date(2026, 11, 16)
    expect(isRegionalManagerApprovalWindowOpen({ workflow_route: "regional", leave_type_key: "annual", preferred_start_date: "2026-12-15" }, today)).toBe(false)
    expect(isRegionalManagerApprovalWindowOpen({ workflow_route: "regional", leave_type_key: "annual", preferred_start_date: "not-a-date" }, today)).toBe(false)
  })

  it("hides a request from the ready queue after a linked reviewer has acted", () => {
    const review = {
      decision: "pending",
      leave_plan_request: {
        leave_type_key: "annual",
        workflow_route: "regional",
        status: "pending_regional_manager_approval",
        hod_decision: "rejected",
      },
    }

    expect(isRegionalManagerForwardedRequest(review)).toBe(true)
    expect(isRegionalAnnualReadyForApproval(review)).toBe(false)
  })
})
