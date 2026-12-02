import { describe, expect, it } from "vitest";

import { formatHttpError } from "../src/main/http-error";

describe("服务端请求错误", () => {
  it("优先展示服务端 detail 文案", async () => {
    const response = new Response(JSON.stringify({ detail: "邮箱已注册" }), { status: 409 });

    await expect(formatHttpError(response, "注册")).resolves.toBe("注册失败：邮箱已注册");
  });

  it("处理 FastAPI 校验错误", async () => {
    const response = new Response(JSON.stringify({ detail: [{ msg: "密码至少需要 8 位" }] }), { status: 422 });

    await expect(formatHttpError(response, "注册")).resolves.toBe("注册失败：密码至少需要 8 位");
  });
});
