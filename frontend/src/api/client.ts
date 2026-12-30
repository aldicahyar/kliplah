export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code = "UNKNOWN_ERROR") {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

interface ErrorEnvelope {
  error?: {
    code?: unknown;
    message?: unknown;
  };
}

async function buildApiError(response: Response): Promise<ApiError> {
  try {
    const data = (await response.json()) as ErrorEnvelope;
    const code =
      typeof data?.error?.code === "string" && data.error.code.trim()
        ? data.error.code
        : `HTTP_${response.status}`;
    const message =
      typeof data?.error?.message === "string" && data.error.message.trim()
        ? data.error.message
        : `Permintaan gagal (HTTP ${response.status}).`;
    return new ApiError(message, response.status, code);
  } catch {
    return new ApiError(
      `Permintaan gagal (HTTP ${response.status}).`,
      response.status,
      `HTTP_${response.status}`,
    );
  }
}

/** The raw answer, for files; a failure is thrown as `ApiError`, as for JSON. */
export async function apiBlob(path: string, init?: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiError("Gagal terhubung ke server API Kliplah.", 0, "NETWORK_ERROR");
  }

  if (!response.ok) {
    throw await buildApiError(response);
  }
  return response;
}

async function executeFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiBlob(path, init);

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

/** Fetch JSON from the backend API, parsing FastAPI error envelopes into `ApiError`. */
export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  return executeFetch<T>(path, {
    ...init,
    headers,
  });
}

/** Upload `FormData` without setting `Content-Type` so the browser supplies the multipart boundary. */
export async function apiUpload<T>(
  path: string,
  formData: FormData,
  init?: Omit<RequestInit, "method" | "body">,
): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.delete("Content-Type");
  return executeFetch<T>(path, {
    ...init,
    method: "POST",
    body: formData,
    headers,
  });
}

/** Send raw UTF-8 text payload (e.g. for `/moments-import` and `/translation-import`). */
export async function apiText<T = unknown>(
  path: string,
  bodyText: string,
  init?: Omit<RequestInit, "method" | "body">,
): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", "text/plain; charset=utf-8");
  return executeFetch<T>(path, {
    ...init,
    method: "POST",
    body: bodyText,
    headers,
  });
}
