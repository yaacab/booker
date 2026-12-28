import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
// Permanently fail closed; never forward requests through the old gateway.
async function retired() { return new NextResponse(null, { status: 404 }); }
export { retired as GET, retired as POST, retired as PUT, retired as PATCH, retired as DELETE };
