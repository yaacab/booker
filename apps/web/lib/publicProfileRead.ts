import { apiBase, ApiError } from "@/lib/api";

// Public detail must stay a public GET: the generic API helper adds account/workspace headers.
export async function readPublicProfile<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(`${apiBase()}${path}`, { signal });
  if (!response.ok) throw new ApiError("Не удалось загрузить профиль", response.status);
  return response.json() as Promise<T>;
}

export function publicProfileReadFailure(error: unknown, notFound: string) {
  const status = error instanceof ApiError ? error.status : undefined;
  if (status === 404) return { message: notFound, retryable: false };
  if (status === 401 || status === 403) return { message: "Профиль недоступен", retryable: false };
  const retryable = status === undefined || status >= 500 || status === 408 || status === 429;
  return {
    message: retryable ? "Временно не удалось загрузить профиль. Попробуйте ещё раз." : "Не удалось загрузить профиль",
    retryable,
  };
}
