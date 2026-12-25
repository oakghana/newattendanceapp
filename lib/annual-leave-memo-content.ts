export function annualLeaveAdviceSubject(year: string) {
  return `ANNUAL LEAVE ADVICE FOR ${year}`
}

export function annualLeaveAdviceBody(year: string) {
  return [
    `In accordance with COCOBOD's vacation leave policy, we wish to inform you that approval has been granted for you to proceed on your annual leave in respect of the year January to December ${year}.`,
    "Your leave details are shown below.",
  ].join("\n\n")
}

export function isInterimLeaveMemoContent(subject?: unknown, body?: unknown) {
  return /leave request received|workflow review|current stage\s*:/i.test(`${String(subject || "")}\n${String(body || "")}`)
}

export function stripAnnualLeavePeriodSentence(body: unknown) {
  return String(body || "")
    .replace(/(?:^|\n)\s*The approved annual leave period is from[^\n]*(?:\n|$)/gi, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

export function normalizeAnnualLeaveMemoContent(year: string, subject?: unknown, body?: unknown) {
  const subjectText = String(subject || "").trim()
  const bodyText = String(body || "").trim()
  const interimSubject = isInterimLeaveMemoContent(subjectText)
  const interimBody = isInterimLeaveMemoContent(undefined, bodyText)
  const cleanedBody = stripAnnualLeavePeriodSentence(bodyText)
  const subjectIsLegacyTemplate = /application for annual leave/i.test(subjectText)
  const bodyIsLegacyTemplate = /we refer to your application dated/i.test(cleanedBody)

  return {
    subject: !subjectText || subjectIsLegacyTemplate || interimSubject
      ? annualLeaveAdviceSubject(year)
      : subjectText.replace(/(annual leave advice for\s+)\d{4}/i, `$1${year}`),
    body: !cleanedBody || bodyIsLegacyTemplate || interimBody
      ? annualLeaveAdviceBody(year)
      : cleanedBody.replace(/(respect of the year January to December\s+)\d{4}/i, `$1${year}`),
  }
}

export function syncAnnualLeaveMemoDates(body: string, data: {
  leave_start_date?: unknown
  leave_end_date?: unknown
  return_to_work_date?: unknown
  approved_days?: unknown
}) {
  const dateToken = String.raw`(?:\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]+\s*,?\s+\d{4}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4})`
  let synchronized = String(body || "")
  synchronized = synchronized.replace(
    new RegExp(`(with effect from\\s+)${dateToken}(\\s+to\\s+)${dateToken}`, "i"),
    `$1${String(data.leave_start_date || "")}$2${String(data.leave_end_date || "")}`,
  )
  synchronized = synchronized.replace(
    new RegExp(`(approved annual leave period(?: is)? from\\s+)${dateToken}(\\s+to\\s+)${dateToken}`, "i"),
    `$1${String(data.leave_start_date || "")}$2${String(data.leave_end_date || "")}`,
  )
  synchronized = synchronized.replace(
    new RegExp(`(resume\\s+(?:duty\\s+)?on\\s+)${dateToken}`, "i"),
    `$1${String(data.return_to_work_date || "")}`,
  )
  return synchronized.replace(/(covers\s+)\d+(?=\s+working day\(s\))/i, `$1${String(data.approved_days || "0")}`)
}
