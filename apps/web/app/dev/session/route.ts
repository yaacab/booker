import { NextResponse } from "next/server";

// Retired: ordinary authenticated sessions are the only supported workflow.
export async function POST() { return new NextResponse(null, { status: 404 }); }
