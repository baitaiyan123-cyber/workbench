export async function formatHttpError(response: Response, action: string): Promise<string> {
  let detail = "服务请求失败";
  try {
    const payload = await response.json() as { detail?: string | Array<{ msg?: string }> };
    if (typeof payload.detail === "string") detail = payload.detail;
    else if (Array.isArray(payload.detail)) detail = payload.detail.map((item) => item.msg).filter(Boolean).join("；") || detail;
  } catch {
    detail = response.statusText || detail;
  }
  return `${action}失败：${detail}`;
}
