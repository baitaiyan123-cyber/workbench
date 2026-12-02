export async function readJsonResponse(response: Response): Promise<unknown> {
  if (response.status === 204) return undefined;
  const body = await response.text();
  return body ? JSON.parse(body) : undefined;
}
