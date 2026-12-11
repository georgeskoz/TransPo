/**
 * Demo mode: the portal runs on sample data in this browser, with no API server. Staff sign in
 * with any email and the code 123456. Meant for clicking through the portal on a Vercel preview
 * before the server exists.
 *
 * On when NEXT_PUBLIC_DEMO_MODE=1, or on a Vercel preview that has no NEXT_PUBLIC_API_URL.
 * Never on a Vercel production deployment, whatever the variables say.
 */
const vercelEnv = process.env.NEXT_PUBLIC_VERCEL_ENV;
const wanted = process.env.NEXT_PUBLIC_DEMO_MODE === "1" || (vercelEnv === "preview" && !process.env.NEXT_PUBLIC_API_URL);

export const DEMO_MODE: boolean = wanted && vercelEnv !== "production";

/** The code demo sign-in accepts (same as the apps' demo mode). */
export const DEMO_CODE = "123456";
