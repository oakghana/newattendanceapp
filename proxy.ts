import { updateSession, updateSessionWithUser } from "@/lib/supabase/middleware";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { ANNIVERSARY_PATH, ANNIVERSARY_ROUTE_ROLES } from "@/lib/anniversary";

// Every authenticated role in the system. Used for pages that are universal
// staff self-service surfaces (apply for leave, apply for a loan, check
// attendance) — any role not listed here would be silently locked out by
// the strict allow-list check below, which is exactly the bug that blocked
// "district_officer" (and any future custom role) from Loan Administration
// and Leave Management. Keep this list as the single source of truth
// instead of duplicating/hand-maintaining a role list per route.
const ALL_STAFF_ROLES = [
  "driver",
  "chief_driver",
  "regional_chief_driver",
  "transport_manager",
  "staff",
  "nsp",
  "intern",
  "it-admin",
  "department_head",
  "regional_manager",
  "admin",
  "loan_office",
  "hr_loan_office",
  "leave_loan_officer",
  "accounts_loan_office",
  "accounts",
  "accounts_executive",
  "director_hr",
  "manager_hr",
  "hr_officer",
  "hr_office",
  "hr_leave_office",
  "leave_loan_officer",
  "hr_records",
  "regional_hr_leave_office",
  "regional_hr",
  "hr_executive",
  "audit_staff",
  "contract",
  "loan_committee",
  "committee",
  "managing_director",
  "secretary",
  "leave_admin",
  "district_officer",
  "leave_loan_officer",
  ]

// Define route protection rules: [pathPattern] => [allowedRoles]
const PROTECTED_ROUTES: Record<string, string[]> = {
  // Admin pages
  "/admin": ["admin"],
  "/dashboard/admin": ["admin"],
  "/dashboard/settings": ["admin"],

  // Every employee must be able to apply for a loan or leave — use the
  // universal role list rather than a hand-maintained subset.
  "/dashboard/loan-app": ALL_STAFF_ROLES.filter((role) => !["contract", "intern", "nsp"].includes(role)),
  "/dashboard/leave-management": ALL_STAFF_ROLES.filter((role) => !["contract", "intern", "nsp"].includes(role)),
  "/dashboard/leave-planning": ALL_STAFF_ROLES.filter((role) => !["contract", "intern", "nsp"].includes(role)),

  // Attendance check-in — the universal landing page for every role after login
  "/dashboard/attendance": ALL_STAFF_ROLES,

  // Staff Dashboard root — all roles
  "/dashboard": ALL_STAFF_ROLES,

  // 80th Anniversary Theme — authorised roles only
  [ANNIVERSARY_PATH]: ANNIVERSARY_ROUTE_ROLES,
  
  // Transport Management — role checks are repeated in each page for defense in depth
  "/dashboard/transport": ["admin", "administrator", "it-admin", "it_admin", "driver", "chief_driver", "regional_chief_driver", "district_officer", "staff", "contract", "audit_staff", "loan_office", "hr_loan_office", "accounts_loan_office", "accounts", "accounts_executive", "transport_manager", "regional_hr", "regional_hr_office", "regional_hr_officer", "regional_hr_leave_office", "regional_leave_office", "regional_manager", "hr_records", "hr_records_officer", "hr_records_manager", "department_head", "managing_director", "director_hr", "manager_hr", "hr", "hr_officer", "hr_leave_office", "leave_loan_officer", "hr_executive", "hr_executive_officer", "secretary", "committee", "loan_committee"],

  // HR Records reference-management queue
  "/dashboard/hr-records": ["admin", "hr_records", "hr_records_officer", "hr_records_manager", "manager_hr", "director_hr", "hr_executive", "hr_executive_officer", "it-admin", "system_admin"],

  // Administrators may view disbursement status; confirmation actions remain Accounts-only.
  "/dashboard/disbursement-confirmation": ["admin", "accounts", "accounts_executive"],

  // Regional Manager pages
  "/dashboard/regional": ["admin", "regional_manager"],
  "/dashboard/department": ["admin", "department_head", "regional_manager"],
  
  // Accounts pages
  "/dashboard/accounts": ["admin", "accounts"],
  
  // Audit pages
  "/dashboard/audit": ["admin", "audit_staff"],

  // MD Approval Hub — restricted to the Managing Director and administrators
  "/dashboard/md-approvals": ["managing_director", "admin"],

  // Secretary Memo Hub — Regional HR users inherit Secretary capabilities with scoped visibility
  "/dashboard/secretary-memos": ["secretary", "hr_records", "hr_records_officer", "hr_records_manager", "regional_hr_leave_office", "regional_hr", "regional_leave_office", "admin", "managing_director", "hr_executive", "hr", "manager_hr", "director_hr", "hr_executive_officer", "leave_loan_officer"],

  // Overview dashboard — all roles
  "/dashboard/overview": ["driver", "chief_driver", "regional_chief_driver", "transport_manager", "staff", "nsp", "intern", "it-admin", "department_head", "regional_manager", "admin", "loan_office", "hr_loan_office", "accounts_loan_office", "accounts", "accounts_executive", "director_hr", "manager_hr", "hr_officer", "hr_leave_office", "leave_loan_officer", "hr_records", "regional_hr_leave_office", "hr_executive", "audit_staff", "contract", "loan_committee", "committee", "managing_director", "secretary", "regional_hr", "leave_admin", "district_officer"],
};

function normalizeRole(role: string | null | undefined): string {
  const normalized = (role || "").toLowerCase().trim().replace(/[-\s]+/g, "_")
  if (normalized === "administrator") return "admin"
  if (normalized === "it_admin") return "it-admin"
  if (["regional_hr_leave_office", "regional_leave_office", "regional_hr_office", "regional_hr_officer", "regional_leave_hr"].includes(normalized)) {
    return "regional_hr"
  }
  if (normalized === "head_of_department") return "department_head"
  return normalized
}

function isProtectedRoute(pathname: string): boolean {
  return Object.keys(PROTECTED_ROUTES).some(
    (pattern) => pathname === pattern || pathname.startsWith(pattern + "/"),
  );
}

function isAuthorizedForRoute(userRole: string | null | undefined, pathname: string): boolean {
  const normalized = normalizeRole(userRole)
  const effectiveRole = normalized === "administrator"
    ? "admin"
    : normalized === "regional_hr_leave_office" || normalized === "regional_leave_office"
      ? "regional_hr"
      : normalized;

  // The universal dashboard surfaces must stay open to every authenticated
  // profile, including roles added after the legacy static allow-list.
  if (effectiveRole && ["/dashboard", "/dashboard/attendance"].includes(pathname)) return true

  // Sort patterns longest-first so more specific routes take priority over
  // parent patterns (e.g. /dashboard/md-approvals beats /dashboard).
  const sortedEntries = Object.entries(PROTECTED_ROUTES).sort(
    ([a], [b]) => b.length - a.length
  );

  for (const [pattern, allowedRoles] of sortedEntries) {
    // Exact match
    if (pathname === pattern) {
      return allowedRoles.some(r => normalizeRole(r) === effectiveRole);
    }

    // Prefix match (pathname starts with pattern + "/")
    if (pathname.startsWith(pattern + "/")) {
      return allowedRoles.some(r => normalizeRole(r) === effectiveRole);
    }
  }

  // If not in protected routes, allow access (public pages)
  return true;
}

export default async function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  
  // Skip auth check for public paths, API routes, and static files
  if (
    pathname.startsWith("/api/") ||
    pathname.startsWith("/_next") ||
    pathname.startsWith("/public/") ||
    pathname.startsWith("/demo/") ||
    pathname === "/" ||
    pathname.startsWith("/auth") ||
    pathname.startsWith("/images/") ||
    pathname.startsWith("/fonts/") ||
    pathname.match(/\.\w+$/) // Files with extensions
  ) {
    return await updateSession(request);
  }

  try {
    // Refresh/propagate auth cookies once and reuse the resolved user, so each
    // navigation costs one Supabase Auth call instead of two.
    const { response, user } = await updateSessionWithUser(request);

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
    const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;
    if (!supabaseUrl || !supabaseKey) {
      return response;
    }

    // Use cookie-aware server client in proxy context.
    const supabase = createServerClient(supabaseUrl, supabaseKey, {
      global: {
        fetch: async (url, options) => {
          const controller = new AbortController()
          const timeout = setTimeout(() => controller.abort(), 5000)
          try {
            return await fetch(url, { ...options, signal: controller.signal })
          } finally {
            clearTimeout(timeout)
          }
        },
      },
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll() {
          // Session cookie writes are handled by updateSession.
        },
      },
    });

    if (!user) {
      if (!isProtectedRoute(pathname)) return response
      return NextResponse.redirect(new URL("/auth/login", request.url));
    }

    // Fetch user profile to get role
    const { data: profile, error: profileError } = await supabase
      .from("user_profiles")
      .select("role")
      .eq("id", user.id)
      .maybeSingle();

    // If profile fetch fails (DB error, network issue), allow access rather than redirect loop
    if (profileError) {
      console.warn(`[Proxy] Profile fetch error for user ${user.id}:`, profileError.message);
      return response;
    }

    const userRole = profile?.role;

    // If no profile yet (new user), allow through to attendance so they can see something
    if (!userRole) {
      if (pathname.startsWith("/dashboard/attendance") || pathname === "/dashboard") {
        return response;
      }
      return NextResponse.redirect(new URL("/dashboard/attendance", request.url));
    }

    // Check authorization for the requested route
    if (!isAuthorizedForRoute(userRole, pathname)) {
      console.warn(
        `[Authorization] User ${user.id} (role: ${userRole}) attempted unauthorized access to ${pathname}`
      );
      // Redirect to attendance (home) not login — login would cause a loop
      // Only redirect to login if user is truly not authenticated
      return NextResponse.redirect(new URL("/dashboard/attendance", request.url));
    }

    return response;
  } catch (error) {
    console.error("[Proxy] Error:", error);
    return await updateSession(request);
  }
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
}
