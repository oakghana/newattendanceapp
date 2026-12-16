import { describe, expect, it } from "vitest"
import {
  isRegionalAnnualReadyForApproval,
  isRegionalManagerForwardedRequest,
} from "../lib/regional-leave-queue"

describe("regional annual leave queue stages", () => {
  it("recognizes forwarded annual requests as ready for the assigned manager", () => {
    const review = {
      decision: "pending",
      leave_plan_request: {
        leave_type_key: "annual",
        workflow_route: "regional",
        status: "pending_regional_manager_approval",
        workflow_stage: "pending_regional_manager_approval",
      },
    }

    expect(isRegionalManagerForwardedRequest(review)).toBe(true)
    expect(isRegionalAnnualReadyForApproval(review)).toBe(true)
  })

  it("treats status as authoritative when the saved workflow stage is stale", () => {
    const request = {
      leave_type_key: "annual_leave",
      workflow_route: "regional",
      status: "pending_regional_manager_approval",
      workflow_stage: "regional_hr_review",
    }

    expect(isRegionalManagerForwardedRequest(request)).toBe(true)
    expect(isRegionalAnnualReadyForApproval(request)).toBe(true)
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
