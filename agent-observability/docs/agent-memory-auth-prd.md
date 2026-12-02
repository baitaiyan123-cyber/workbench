# Agent 用户体系与长期记忆 PRD

版本：v1.0  
日期：2026-11-17  
状态：需求设计稿  
适用项目：`agent-observability`

## 1. 背景

当前 Agent 通过 FastAPI 提供 `/agent-call` 接口，前端是单页聊天页面。每次请求只包含当前问题，AgentState 只在当前请求生命周期内存在，因此系统无法识别用户、恢复历史会话，也无法在跨会话时记住用户的稳定偏好。

本需求为项目增加用户身份、会话持久化、会话摘要和用户长期记忆能力。数据使用本地 Docker PostgreSQL 保存，长期记忆使用 PostgreSQL + pgvector 进行语义召回。

## 2. 问题定义

### 2.1 用户问题

- 用户刷新页面或重新登录后，无法继续之前的会话。
- Agent 无法区分不同用户，存在记忆串用户的风险。
- 长对话全部拼接到 Prompt 会造成上下文过长。
- 用户明确表达的偏好无法跨会话复用。
- 当前系统没有记忆查看、修改和删除能力。

### 2.2 当前系统限制

- 没有用户表和认证机制。
- `/agent-call` 不包含用户身份和会话标识。
- 原始消息只存在前端内存，不持久化。
- 没有 PostgreSQL 服务。
- 没有 Embedding 模型配置和向量索引。
- Trace 已记录完整 Prompt/Response，但缺少记忆处理过程的观测信息。

## 3. 产品目标

### 3.1 核心目标

1. 用户可以使用邮箱和密码注册、登录和退出。
2. 后端可以可靠识别当前用户，所有会话和记忆按用户隔离。
3. 每轮对话原文可以持久化，并能恢复当前会话。
4. 当前会话过长时，系统可以生成并使用会话摘要。
5. 每轮完成的对话都进入长期记忆判断流程，但只有符合规则的内容才会保存。
6. 长期记忆可以通过语义检索，在调用 LLM 前召回到当前上下文。
7. 用户可以查看和删除自己的长期记忆。
8. 记忆链路可观测、可失败降级、可重试。
9. Web 页面统一使用简体中文，覆盖认证、聊天、状态、错误和记忆管理界面。

### 3.2 非目标

以下内容不纳入第一版闭环：

- 邮箱验证码和邮箱验证。
- 忘记密码和密码找回。
- 微信、Google、GitHub 等第三方登录。
- 多租户组织、管理员后台和团队共享记忆。
- 自动执行高风险操作。
- 使用聊天历史直接训练模型。
- 将所有聊天消息自动转换为长期记忆。

## 4. 用户与使用场景

### 4.1 普通用户

用户通过邮箱注册并登录，创建会话，与 Agent 对话。用户明确要求 Agent 记住某个偏好后，未来会话中 Agent 可以使用该信息。

### 4.2 典型场景

#### 场景 A：注册登录

用户首次访问页面，进入注册页，填写邮箱和密码。注册成功后自动登录并进入聊天页面。

#### 场景 B：恢复会话

用户重新登录后查看自己的会话列表，进入某个会话，系统加载会话摘要和最近消息。

#### 场景 C：明确保存记忆

用户说：“我平时喜欢喝咖啡，请记住这一点。”系统识别出长期记忆候选，经过校验后保存为用户偏好。

#### 场景 D：跨会话召回

用户新建会话并询问：“推荐一个适合我的饮品。”系统在调用 LLM 前召回“用户喜欢喝咖啡”，并将其作为上下文。

#### 场景 E：用户删除记忆

用户打开记忆管理页面，查看已保存内容，删除不准确或不希望保留的记忆。删除后该记忆不能再被召回。

## 5. 产品原则

1. **原始消息和长期记忆分离**：原始消息用于还原对话，长期记忆用于复用稳定事实。
2. **用户隔离优先**：任何记忆查询都必须带服务端解析出的 `user_id`，不能信任前端传入的用户 ID。
3. **模型负责判断，应用负责落库**：LLM 只能生成结构化记忆候选，不能直接写数据库。
4. **默认可解释**：每条记忆记录来源消息、置信度、更新时间和状态。
5. **失败可降级**：记忆服务失败不能阻断正常对话。
6. **异步处理**：记忆提取和 Embedding 生成进入可靠的后台任务，不阻塞用户主请求。
7. **可删除、可回溯**：用户能够删除自己的记忆，系统保留必要的审计信息。

## 6. 功能范围与优先级

### 6.1 P0：核心闭环

- 邮箱注册、登录、退出。
- Web 页面核心流程中文化。
- HttpOnly Cookie 会话。
- 用户、会话、消息持久化。
- 当前会话最近消息加载。
- 会话摘要生成和使用。
- 每轮对话后的记忆提取任务。
- 明确“请记住”意图的优先处理。
- 记忆去重、更新、冲突处理的基础规则。
- Embedding 生成和 pgvector 语义召回。
- 记忆列表和删除接口。
- 记忆相关 Trace 和 Prometheus 指标。

### 6.2 P1：增强能力

- 前端会话列表。
- 前端记忆管理页面。
- 记忆编辑和恢复。
- 记忆重要性和过期策略配置。
- 记忆召回解释，例如显示“本次回答参考了哪些记忆”。
- 任务失败重试和死信任务管理。

### 6.3 P2：后续能力

- 邮箱验证和密码找回。
- 多设备会话管理。
- 团队共享记忆和组织权限。
- 记忆导出。
- 管理员审计和合规报表。

## 7. 用户流程

### 7.1 注册流程

```text
打开聊天页面
  -> 未登录
  -> 注册页
  -> 输入邮箱和密码
  -> 后端校验并创建用户
  -> 创建登录会话
  -> 设置 HttpOnly Cookie
  -> 进入聊天页
```

规则：

- 邮箱统一转小写后保存。
- 邮箱必须唯一。
- 密码不得明文保存。
- 第一版不发送邮箱验证码。
- 注册成功后自动登录。

### 7.2 登录流程

```text
输入邮箱和密码
  -> 后端查询用户
  -> 校验密码哈希
  -> 创建会话
  -> 写入 HttpOnly Cookie
  -> 返回当前用户信息
```

失败时统一提示“邮箱或密码错误”，避免暴露邮箱是否存在。

### 7.3 对话流程

```text
用户发送消息
  -> 服务端解析登录用户
  -> 创建或校验 conversation_id
  -> 保存用户原始消息
  -> 查询会话摘要和最近消息
  -> 查询用户长期记忆
  -> 组装 Agent 上下文
  -> 调用现有 LangGraph Agent
  -> 保存 AI 回复
  -> 返回响应
  -> 发布 memory extraction 任务
```

### 7.4 长期记忆流程

```text
对话完成事件
  -> memory_extraction_model
  -> 返回结构化记忆候选或 no-op
  -> 应用层策略校验
  -> 去重/更新/冲突处理
  -> 生成 embedding
  -> 写入 memories
  -> 记录处理结果和审计信息
```

每轮对话都进入判断流程，但不代表每轮都会生成或保存记忆。

## 8. 认证与用户体系

### 8.1 认证方式

第一版使用服务端会话 + HttpOnly Cookie，不把 JWT 暴露给前端 JavaScript。

Cookie 建议：

```text
名称：agent_session
HttpOnly：true
SameSite：Lax
Secure：本地 HTTP 为 false，生产 HTTPS 为 true
过期时间：7 天
```

服务端数据库只保存会话 token 的哈希值，不保存明文 token。

### 8.2 密码规则

- 最少 8 位。
- 后端使用 Argon2id 或 bcrypt 哈希。
- 不允许保存明文密码。
- 登录失败返回统一错误信息。
- 第一版不实现密码找回。

### 8.3 身份安全规则

- `user_id` 由后端根据会话解析。
- `/agent-call` 不接受可覆盖当前身份的 `user_id` 字段。
- 所有会话、消息、记忆查询都必须带用户范围条件。
- 删除记忆前必须确认该记录属于当前用户。
- 未登录用户不能调用 Agent 核心接口。

## 9. 对话和记忆模型

### 9.1 原始消息

每条消息实时保存，保存用户消息、AI 回复和工具消息。

```text
messages
- id UUID PRIMARY KEY
- conversation_id UUID NOT NULL
- user_id UUID NOT NULL
- role VARCHAR(20) NOT NULL
- content TEXT NOT NULL
- metadata JSONB
- created_at TIMESTAMP WITH TIME ZONE NOT NULL
```

`role` 支持：`user`、`assistant`、`tool`、`system`。

### 9.2 会话摘要

摘要属于会话，不属于用户。摘要用于压缩上下文，不能替代原始消息。

```text
conversation_summaries
- id UUID PRIMARY KEY
- conversation_id UUID NOT NULL
- user_id UUID NOT NULL
- summary TEXT NOT NULL
- covered_until_message_id UUID
- version INTEGER NOT NULL
- created_at TIMESTAMP WITH TIME ZONE NOT NULL
- updated_at TIMESTAMP WITH TIME ZONE NOT NULL
```

触发条件：

- 当前会话消息超过配置轮数，例如 10～20 轮。
- 当前上下文估算 Token 超过阈值。
- 用户主动结束会话。

### 9.3 长期记忆

长期记忆属于用户，与具体会话解耦。

```text
memories
- id UUID PRIMARY KEY
- user_id UUID NOT NULL
- memory_type VARCHAR(50) NOT NULL
- memory_key VARCHAR(100)
- memory_value JSONB
- content TEXT NOT NULL
- embedding VECTOR(EMBEDDING_DIMENSIONS)
- confidence NUMERIC(4,3)
- importance NUMERIC(4,3)
- status VARCHAR(20) NOT NULL
- source_conversation_id UUID
- source_message_id UUID
- last_used_at TIMESTAMP WITH TIME ZONE
- expires_at TIMESTAMP WITH TIME ZONE
- created_at TIMESTAMP WITH TIME ZONE NOT NULL
- updated_at TIMESTAMP WITH TIME ZONE NOT NULL
- deleted_at TIMESTAMP WITH TIME ZONE
```

`status` 支持：

- `active`：可被召回。
- `superseded`：已被新记忆替代。
- `deleted`：用户删除或策略删除，不再召回。
- `pending`：候选记忆，尚未完成校验和向量生成。

常见 `memory_type`：

- `profile`：称呼、所在城市等用户资料。
- `preference`：语言、饮食、风格等偏好。
- `habit`：长期习惯。
- `instruction`：用户对 Agent 的长期行为要求。
- `fact`：用户明确提供且可复用的事实。

### 9.4 向量索引

Embedding 是 `content` 的向量化结果，不能替代原始文本。推荐使用 pgvector 的余弦距离索引，并在查询时强制增加 `user_id` 和 `status='active'` 条件。

向量维度必须由 Embedding 模型固定配置，不能在同一张表中混用不同维度。

## 10. 记忆提取规则

### 10.1 提取触发

每轮对话完成后发布记忆提取任务。以下情况提高优先级：

- 用户明确使用“记住”“以后都”“我的偏好是”等表达。
- 用户提供稳定的个人信息或行为偏好。
- 当前消息与已有记忆产生明显更新或冲突。

### 10.2 不应保存的内容

- 一次性任务信息。
- 临时验证码、密码、支付信息。
- 身份证、银行卡等高敏感信息，除非未来有明确合规设计。
- 仅用于当前请求的工具参数。
- 无法确认归属或置信度过低的信息。

### 10.3 模型输出协议

记忆提取模型必须使用结构化输出：

```json
{
  "should_remember": true,
  "memories": [
    {
      "memory_type": "preference",
      "memory_key": "favorite_drink",
      "memory_value": "咖啡",
      "content": "用户喜欢喝咖啡",
      "confidence": 0.96,
      "importance": 0.80,
      "reason": "用户明确要求记住"
    }
  ]
}
```

无长期记忆时必须返回：

```json
{
  "should_remember": false,
  "memories": []
}
```

### 10.4 去重与冲突

- 同一用户、同一 `memory_key` 的新值覆盖旧值时，旧记录标记为 `superseded`。
- 语义相似且内容一致的记忆合并，不重复创建。
- 冲突事实不能静默覆盖，应提高新记忆版本并保留来源。
- 低于置信度阈值的候选进入 `pending` 或直接丢弃。
- 用户明确删除的记忆不得在短期内自动恢复，除非用户再次明确要求保存。

## 11. 记忆召回规则

召回发生在每次调用 Agent 前：

```text
当前用户问题
  -> 生成 query embedding
  -> user_id 范围内查询 active memories
  -> 按相似度、importance、时间衰减排序
  -> 取 Top-K
  -> 注入 Agent 上下文
```

推荐默认参数：

- `top_k=5`。
- 相似度低于阈值不召回。
- 只查询当前用户的 `active` 记忆。
- 记忆总上下文长度设置上限。
- 记录召回的记忆 ID，便于审计和评估。

上下文优先级：

```text
系统指令
  > 当前用户问题
  > 当前会话摘要
  > 最近原始消息
  > 相关长期记忆
```

长期记忆不能覆盖系统指令，也不能绕过工具权限和安全策略。

## 12. API 设计

### 12.1 注册

```http
POST /auth/register
Content-Type: application/json
```

```json
{
  "email": "user@example.com",
  "password": "example-password"
}
```

成功：`201 Created`，设置登录 Cookie，返回当前用户信息。  
重复邮箱：`409 Conflict`。  
参数错误：`422 Unprocessable Entity`。

### 12.2 登录

```http
POST /auth/login
Content-Type: application/json
```

成功：`200 OK`，设置登录 Cookie。  
失败：`401 Unauthorized`，不区分邮箱不存在或密码错误。

### 12.3 当前用户

```http
GET /auth/me
```

未登录：`401 Unauthorized`。  
成功返回内部用户标识和邮箱，不能返回密码哈希。

### 12.4 退出

```http
POST /auth/logout
```

撤销当前会话并清除 Cookie。

### 12.5 Agent 请求

```http
POST /agent-call
Content-Type: application/json
```

```json
{
  "query": "我上次喜欢的饮品是什么？",
  "conversation_id": "optional-conversation-id"
}
```

服务端从 Cookie 获取用户身份，不接受客户端提交的 `user_id` 作为权限依据。

### 12.6 记忆列表

```http
GET /memories?status=active&limit=50&offset=0
```

只返回当前登录用户的记忆。

### 12.7 删除记忆

```http
DELETE /memories/{memory_id}
```

删除后不再参与召回。建议第一版使用软删除，保留必要审计信息。

## 13. 前端页面

### 13.1 页面

- 登录页。
- 注册页。
- 聊天页。
- 记忆管理页，P1。

页面默认语言为简体中文（`zh-CN`）。除接口路径、模型名称、Prometheus、Tempo 等技术标识外，所有用户可见标题、按钮、状态、错误、空状态和确认提示均使用中文。

### 13.2 未登录状态

- 访问聊天页时调用 `/auth/me`。
- 返回 `401` 时跳转登录页。
- 登录成功后回到原访问页面。
- 不在前端保存密码和 Session Token。

### 13.3 登录错误

- 邮箱格式错误：提示修正邮箱。
- 密码长度不足：提示密码要求。
- 登录失败：统一提示“邮箱或密码错误”。
- 网络错误：保留输入内容，允许重试。

## 14. 系统架构

```text
Browser
  |
  | HttpOnly Cookie
  v
FastAPI
  ├─ AuthService
  ├─ ConversationService
  ├─ MemoryRecallService
  ├─ AgentGraph
  └─ MemoryExtractionWorker
       |
       v
PostgreSQL + pgvector
       |
       ├─ users
       ├─ auth_sessions
       ├─ conversations
       ├─ messages
       ├─ conversation_summaries
       ├─ memories
       └─ memory_jobs
```

### 14.1 可靠任务

记忆提取不直接依赖进程内 BackgroundTask 作为唯一机制。推荐使用 `memory_jobs` 表记录任务状态，后续可由独立 worker 消费。

任务状态：

```text
pending -> processing -> succeeded
                     \-> retryable
                     \-> failed
```

任务至少包含：

- `user_id`
- `conversation_id`
- 触发消息范围
- 任务类型
- 重试次数
- 错误信息
- 创建和更新时间

## 15. 观测与指标

### 15.1 Trace

增加以下 Span：

- `auth.register`
- `auth.login`
- `conversation.load`
- `memory.recall`
- `memory.extraction`
- `memory.policy_check`
- `memory.embedding`
- `memory.persist`
- `conversation.summary`

Span 属性建议记录：

- `user.id_hash`，不直接暴露邮箱。
- `conversation.id`。
- `memory.candidate_count`。
- `memory.recalled_count`。
- `memory.persisted_count`。
- `memory.status`。
- `memory.job_id`。
- `embedding.model`。

是否记录完整记忆文本应通过配置控制。开发环境可以开启，生产环境应默认关闭或脱敏。

### 15.2 Prometheus 指标

```text
auth_register_total
auth_login_total
auth_login_failures_total
conversation_messages_total
conversation_summary_total
memory_extraction_total
memory_extraction_errors_total
memory_recall_total
memory_recall_hits_total
memory_recall_latency_seconds
memory_embedding_errors_total
memory_persist_total
memory_deleted_total
```

## 16. 异常与降级

| 异常 | 系统行为 |
|---|---|
| PostgreSQL 不可用 | 主对话可以按配置降级；记忆读写任务重试 |
| Embedding 服务不可用 | 保存文本记忆为 pending，后续补生成向量 |
| 记忆提取模型失败 | 原始消息已保存，任务进入可重试状态 |
| 记忆召回失败 | 不注入长期记忆，继续使用当前会话上下文 |
| 会话不存在 | 返回 404，不允许跨用户访问 |
| Cookie 无效 | 返回 401，前端跳转登录 |
| 重复注册 | 返回 409，不泄漏其他账户信息 |
| 摘要生成失败 | 使用最近原始消息，后续重试摘要 |

## 17. 安全与隐私

- 密码只保存 Argon2id/bcrypt 哈希。
- Cookie 使用 HttpOnly，生产启用 Secure。
- 所有查询强制带 `user_id` 条件。
- 记忆表和消息表不允许跨用户查询。
- 记忆删除采用软删除并记录操作时间。
- 对高敏感信息进行规则过滤和模型二次判断。
- Trace 中的 Prompt、Response、Memory 内容可配置关闭或脱敏。
- 生产环境必须修改默认 Grafana 管理员密码。
- 生产环境不使用 `allow_origins=*`。

## 18. 指标与评估

### 18.1 核心指标

- 注册成功率。
- 登录成功率。
- 有效会话恢复率。
- 长期记忆召回命中率。
- 用户明确要求记忆的保存成功率。
- 记忆误保存率。
- 记忆误召回率。
- 记忆删除生效率。
- Agent 任务成功率变化。

### 18.2 评估集

建立包含以下类别的测试集：

- 明确要求保存记忆。
- 普通闲聊，不应保存。
- 临时信息，不应保存。
- 偏好更新和冲突。
- 多用户隔离。
- 删除后不可召回。
- 中英文混合表达。
- 隐私和敏感信息。

## 19. 验收标准

### 19.1 认证

- Given 一个未注册邮箱，When 提交合法邮箱和密码，Then 创建用户并自动登录。
- Given 已注册邮箱，When 再次注册，Then 返回 409。
- Given 正确凭据，When 登录，Then 设置 HttpOnly Cookie 并可访问聊天页。
- Given 错误凭据，When 登录，Then 返回统一的 401 错误。
- Given 已登录用户，When 退出，Then 当前 Cookie 失效。
- Given 未登录用户，When 调用 `/agent-call`，Then 返回 401。

### 19.2 用户隔离

- Given 用户 A 的会话和记忆，When 用户 B 请求同一资源 ID，Then 返回 404 或 403，不能泄漏内容。
- Given 用户 A 登录，When 查询记忆，Then 只返回 A 的 active 记忆。

### 19.3 消息和摘要

- Given 一轮完整对话，Then 用户消息和 AI 回复均写入 `messages`。
- Given 会话超过摘要阈值，Then 创建或更新 `conversation_summaries`。
- Given 摘要任务失败，Then 原始消息仍然完整保留。

### 19.4 长期记忆

- Given 用户说“请记住我喜欢喝咖啡”，Then 生成一条用户级长期记忆。
- Given 普通一次性问题，Then 允许模型返回 no-op，不创建长期记忆。
- Given 新记忆与旧记忆冲突，Then 旧记忆标记为 superseded，新记忆成为 active。
- Given 新记忆已保存，Then 能生成并保存对应 embedding。
- Given 用户提问与历史记忆语义相关，Then 在 LLM 调用前召回相关记忆。
- Given 用户删除记忆，Then 后续召回不再返回该记忆。

### 19.5 降级

- Given 记忆提取模型不可用，Then Agent 仍能完成主回答，任务进入重试状态。
- Given Embedding 服务不可用，Then 文本记忆不丢失，记录 pending 状态。
- Given PostgreSQL 暂时不可用，Then 错误被记录并可观察，不泄漏异常堆栈给用户。

## 20. 版本规划

### V1：身份和持久化基础

- PostgreSQL Docker 服务。
- 用户注册、登录、退出。
- 会话和原始消息存储。
- Agent 请求绑定服务端用户身份。
- 最近消息恢复。

### V2：摘要和长期记忆

- 会话摘要表和摘要任务。
- 记忆提取模型。
- 记忆策略校验、去重和冲突处理。
- memories 表。
- 记忆列表和删除接口。

### V3：向量召回

- Embedding 服务配置。
- pgvector 扩展和索引。
- 请求前 Top-K 语义召回。
- 召回 Trace 和指标。

### V4：管理与评估

- 前端记忆管理页面。
- 记忆召回解释。
- 任务重试与失败管理。
- 离线评估集和线上质量指标。

## 21. 风险与应对

| 风险 | 应对 |
|---|---|
| 模型把临时信息保存为长期记忆 | 结构化输出、策略层、置信度阈值、用户删除 |
| 记忆召回错误影响回答 | Top-K、相似度阈值、来源记录、回放评估 |
| 用户数据串库 | 服务端身份解析、所有查询带 user_id、隔离测试 |
| Embedding 模型更换导致维度不一致 | 固定模型版本，迁移时重建向量 |
| 异步任务丢失 | memory_jobs 持久化、重试和幂等键 |
| Trace 泄露记忆内容 | 生产环境关闭完整内容属性或做脱敏 |
| 数据库迁移失败 | 版本化迁移脚本、启动前校验、备份恢复演练 |

## 22. 待确认事项

第一版实现前需要最终确认：

1. Embedding 模型使用中转站接口还是本地部署。
2. Embedding 模型的向量维度。
3. 会话摘要的 Token 阈值和保留消息数。
4. 记忆内容在生产 Trace 中是否默认脱敏。
5. 记忆任务使用独立 worker，还是先由 API 进程消费 `memory_jobs`。

