import { db } from "@/lib/server/db";
import { currentUser } from "@/lib/server/session";
import { handleSubmit } from "@/lib/server/submit";

// Seconds. A Python submission can take up to ~27 s (5 s queue wait + a budget of up to 22 s, see pythonBudgetMs)
// plus database time. On Vercel this must fit the plan: Hobby caps functions at 10 s
// by default (configurable up to 60 s with Fluid compute), Pro defaults to 15 s and
// can go to 300 s. A lower plan limit kills the request mid-judge (the sandbox
// children then end through their own limits, see lib/judge-python.ts).
export const maxDuration = 30;

// Judging logic and the HTTP contract live in lib/server/submit.ts (testable
// without Next's request scope).
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return handleSubmit(request, (await params).id, {
    db,
    getUser: currentUser,
  });
}
