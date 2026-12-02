const MAX_LENGTH = 2000;

const state = {
  messages: [],
  pending: false,
  lastQuery: "",
  conversationId: null,
  conversations: [],
  usage: null,
  modelContext: null,
  followStream: true,
  programmaticScroll: false,
};

const elements = {
  composer: document.querySelector("#composer"),
  query: document.querySelector("#query"),
  sendButton: document.querySelector("#send-button"),
  clearButton: document.querySelector("#clear-button"),
  retryButton: document.querySelector("#retry-button"),
  errorPanel: document.querySelector("#error-panel"),
  errorMessage: document.querySelector("#error-message"),
  emptyState: document.querySelector("#empty-state"),
  messages: document.querySelector("#messages"),
  charCount: document.querySelector("#char-count"),
  composerState: document.querySelector("#composer-state"),
  serviceStatus: document.querySelector("#service-status"),
  serviceStatusLabel: document.querySelector("#service-status-label"),
  sessionCount: document.querySelector("#session-count"),
  sessionTokenCount: document.querySelector("#session-token-count"),
  contextTokenCount: document.querySelector("#context-token-count"),
  contextWindowCount: document.querySelector("#context-window-count"),
  contextUsageRatio: document.querySelector("#context-usage-ratio"),
  memoryList: document.querySelector("#memory-list"),
  memoryEmpty: document.querySelector("#memory-empty"),
  refreshMemories: document.querySelector("#refresh-memories"),
  conversationList: document.querySelector("#conversation-list"),
  conversationEmpty: document.querySelector("#conversation-empty"),
  newConversationButton: document.querySelector("#new-conversation-button"),
};

function renderConversations() {
  elements.conversationList.replaceChildren();
  elements.conversationEmpty.hidden = state.conversations.length > 0;
  for (const conversation of state.conversations) {
    const item = document.createElement("li");
    item.className = conversation.id === state.conversationId ? "conversation-item active" : "conversation-item";

    const select = document.createElement("button");
    select.type = "button";
    select.className = "conversation-select";
    select.textContent = conversation.title || "未命名会话";
    select.addEventListener("click", () => selectConversation(conversation.id));

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "conversation-remove";
    remove.title = "删除会话";
    remove.setAttribute("aria-label", `删除会话：${conversation.title || "未命名会话"}`);
    remove.textContent = "×";
    remove.addEventListener("click", () => deleteConversation(conversation.id));

    item.append(select, remove);
    elements.conversationList.append(item);
  }
}

async function loadConversations(selectCurrent = false) {
  const response = await fetch("/conversations", { credentials: "same-origin" });
  if (!response.ok) return;
  state.conversations = await response.json();
  renderConversations();
  if (!selectCurrent) return;

  const selected = state.conversations.find((conversation) => conversation.id === state.conversationId)
    || state.conversations[0];
  if (selected) {
    updateUsage(selected.usage);
    await selectConversation(selected.id);
  } else {
    state.messages = [];
    state.conversationId = null;
    updateUsage(null);
    renderMessages();
  }
}

async function selectConversation(conversationId) {
  const response = await fetch(`/conversations/${conversationId}/messages`, { credentials: "same-origin" });
  if (!response.ok) {
    showError("会话加载失败，请重试");
    return;
  }
  state.conversationId = conversationId;
  state.messages = await response.json();
  state.followStream = true;
  const selected = state.conversations.find((conversation) => conversation.id === conversationId);
  updateUsage(selected?.usage || null);
  renderConversations();
  renderMessages();
  scrollMessagesToBottom();
  elements.query.focus();
}

async function createConversation() {
  if (state.pending) return;
  elements.newConversationButton.disabled = true;
  clearError();
  try {
    const response = await fetch("/conversations", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.detail || "新建会话失败，请重试");
    await loadConversations(false);
    await selectConversation(payload.id);
  } catch (error) {
    showError(error instanceof Error ? error.message : "新建会话失败，请重试");
  } finally {
    elements.newConversationButton.disabled = false;
  }
}

async function deleteConversation(conversationId) {
  const conversation = state.conversations.find((item) => item.id === conversationId);
  const title = conversation?.title || "未命名会话";
  if (!window.confirm(`确定删除“${title}”吗？删除后无法恢复。`)) return;

  try {
    const response = await fetch(`/conversations/${conversationId}`, {
      method: "DELETE",
      credentials: "same-origin",
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.detail || "删除会话失败，请重试");
    if (conversationId === state.conversationId) {
      state.conversationId = null;
      state.messages = [];
      await loadConversations(true);
    } else {
      await loadConversations(false);
    }
  } catch (error) {
    showError(error instanceof Error ? error.message : "删除会话失败，请重试");
  }
}

async function loadMemories() {
  const response = await fetch("/memories", { credentials: "same-origin" });
  if (!response.ok) return;
  const memories = await response.json();
  elements.memoryList.replaceChildren();
  elements.memoryEmpty.hidden = memories.length > 0;
  for (const memory of memories) {
    const item = document.createElement("li");
    const content = document.createElement("span");
    content.textContent = memory.content;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "memory-remove";
    remove.title = "删除这条长期记忆";
    remove.setAttribute("aria-label", "删除这条长期记忆");
    remove.textContent = "×";
    remove.addEventListener("click", async () => {
      await fetch(`/memories/${memory.id}`, { method: "DELETE", credentials: "same-origin" });
      await loadMemories();
    });
    item.append(content, remove);
    elements.memoryList.append(item);
  }
}

async function loadModelContext() {
  const response = await fetch("/runtime/model", { credentials: "same-origin" });
  if (!response.ok) return;
  state.modelContext = await response.json();
  if (!state.usage) {
    elements.contextWindowCount.textContent = formatTokens(state.modelContext.context_window_tokens);
  }
}

async function loadLatestConversation() {
  await loadConversations(true);
}

function setServiceStatus(status, label) {
  elements.serviceStatus.dataset.state = status;
  elements.serviceStatusLabel.textContent = label;
}

function updateCount() {
  elements.charCount.textContent = `${elements.query.value.length} / ${MAX_LENGTH}`;
}

function updateSessionCount() {
  const count = state.messages.length;
  elements.sessionCount.textContent = `${count} 条消息`;
}

function formatTokens(value) {
  return Number(value || 0).toLocaleString("zh-CN");
}

function updateUsage(usage) {
  state.usage = usage;
  if (!usage) {
    elements.sessionTokenCount.textContent = "0";
    elements.contextTokenCount.textContent = "暂无请求";
    elements.contextWindowCount.textContent = state.modelContext
      ? formatTokens(state.modelContext.context_window_tokens)
      : "加载中";
    elements.contextUsageRatio.textContent = "0%";
    return;
  }
  elements.sessionTokenCount.textContent = formatTokens(usage.session_total_tokens);
  elements.contextTokenCount.textContent = formatTokens(usage.last_input_tokens);
  elements.contextWindowCount.textContent = formatTokens(usage.context_window_tokens);
  elements.contextUsageRatio.textContent = `${usage.context_usage_percent || 0}%`;
}

function positionMetricTooltip(help) {
  const tooltip = help.querySelector(".metric-tooltip");
  if (!tooltip) return;
  const icon = help.getBoundingClientRect();
  const margin = 12;
  const gap = 8;
  const tooltipWidth = Math.min(220, window.innerWidth - margin * 2);
  const left = Math.min(
    Math.max(margin, icon.left),
    window.innerWidth - tooltipWidth - margin,
  );
  tooltip.style.setProperty("--tooltip-left", `${left}px`);
  tooltip.style.setProperty("--tooltip-top", `${icon.bottom + gap}px`);

  requestAnimationFrame(() => {
    const height = tooltip.offsetHeight;
    if (icon.bottom + gap + height > window.innerHeight - margin) {
      tooltip.style.setProperty(
        "--tooltip-top",
        `${Math.max(margin, icon.top - height - gap)}px`,
      );
    }
  });
}

function setupMetricTooltips() {
  document.querySelectorAll(".metric-help").forEach((help) => {
    const show = () => {
      help.classList.add("is-tooltip-visible");
      positionMetricTooltip(help);
    };
    const hide = () => help.classList.remove("is-tooltip-visible");
    help.addEventListener("mouseenter", show);
    help.addEventListener("mouseleave", hide);
    help.addEventListener("focus", show);
    help.addEventListener("blur", hide);
  });
  window.addEventListener("resize", () => {
    document.querySelectorAll(".metric-help.is-tooltip-visible").forEach(positionMetricTooltip);
  });
}

function isMessagesNearBottom() {
  const distance = elements.messages.scrollHeight - elements.messages.scrollTop - elements.messages.clientHeight;
  return distance <= 48;
}

function scrollMessagesToBottom() {
  state.programmaticScroll = true;
  elements.messages.scrollTop = elements.messages.scrollHeight;
  requestAnimationFrame(() => {
    state.programmaticScroll = false;
  });
}

function createMessageElement(role, content, loading = false) {
  const row = document.createElement("div");
  row.className = `message-row ${role}`;
  if (loading) {
    row.dataset.loading = "true";
  }

  const message = document.createElement("article");
  message.className = "message";

  const meta = document.createElement("span");
  meta.className = "message-meta";
  meta.textContent = role === "user" ? "你" : "助手";

  const bubble = document.createElement("div");
  bubble.className = `message-bubble${loading ? " loading" : ""}`;

  if (loading) {
    for (let index = 0; index < 3; index += 1) {
      const dot = document.createElement("span");
      dot.className = "loading-dot";
      dot.setAttribute("aria-hidden", "true");
      bubble.append(dot);
    }
    bubble.setAttribute("aria-label", "助手正在思考");
  } else {
    bubble.textContent = content;
  }

  message.append(meta, bubble);
  row.append(message);
  return row;
}

function renderMessages() {
  elements.messages.replaceChildren();
  elements.emptyState.hidden = state.messages.length > 0;
  elements.clearButton.disabled = state.messages.length === 0 || state.pending;

  for (const message of state.messages) {
    elements.messages.append(createMessageElement(message.role, message.content));
  }

  updateSessionCount();
}

function addLoadingMessage() {
  const loading = createMessageElement("assistant", "", true);
  elements.messages.append(loading);
  if (state.followStream) {
    scrollMessagesToBottom();
  }
}

function removeLoadingMessage() {
  elements.messages.querySelector('[data-loading="true"]')?.remove();
}

function showError(message) {
  elements.errorMessage.textContent = message;
  elements.errorPanel.hidden = false;
}

function clearError() {
  elements.errorPanel.hidden = true;
  elements.errorMessage.textContent = "";
  if (!state.pending) {
    setServiceStatus("ready", TEXT.ready);
  }
}

function setPending(pending) {
  state.pending = pending;
  elements.query.disabled = pending;
  elements.sendButton.disabled = pending;
  elements.clearButton.disabled = pending || state.messages.length === 0;
  elements.composerState.textContent = pending ? "正在处理..." : "准备好回答你的问题";
  setServiceStatus(pending ? "working" : "ready", pending ? TEXT.working : TEXT.ready);
}

async function consumeSse(response, onEvent) {
  if (!response.body) {
    throw new Error("浏览器不支持流式响应");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const dispatch = (block) => {
    if (!block.trim()) return;
    let eventName = "message";
    const dataLines = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length > 0) {
      onEvent(eventName, JSON.parse(dataLines.join("\n")));
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() || "";
    blocks.forEach(dispatch);
    if (done) {
      dispatch(buffer);
      break;
    }
  }
}

async function sendMessage(query, addUserMessage = true) {
  if (!query || state.pending) {
    return;
  }

  clearError();
  state.lastQuery = query;
  state.followStream = isMessagesNearBottom();
  if (addUserMessage) {
    state.messages.push({ role: "user", content: query });
    renderMessages();
    elements.query.value = "";
    updateCount();
  }

  setPending(true);
  addLoadingMessage();
  let streamingAnswer = false;
  let streamedContent = "";
  let completed = false;

  try {
    const response = await fetch("/agent-call/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ query, conversation_id: state.conversationId }),
    });

    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.detail || `请求失败（状态码 ${response.status}）`);
    }

    await consumeSse(response, (eventName, payload) => {
      if (eventName === "conversation") {
        state.conversationId = payload.conversation_id || state.conversationId;
      } else if (eventName === "status") {
        const labels = {
          preparing: "准备上下文...",
          summary_completed: "摘要已完成，继续回答...",
          generating: "正在生成回答...",
        };
        elements.composerState.textContent = labels[payload.stage] || "正在处理...";
      } else if (eventName === "delta") {
        if (!streamingAnswer) {
          removeLoadingMessage();
          state.messages.push({ role: "assistant", content: "" });
          streamingAnswer = true;
        }
        streamedContent += payload.content || "";
        state.messages[state.messages.length - 1].content = streamedContent;
        renderMessages();
        if (state.followStream) {
          scrollMessagesToBottom();
        }
      } else if (eventName === "usage") {
        updateUsage(payload);
      } else if (eventName === "done") {
        completed = true;
        state.conversationId = payload.conversation_id || state.conversationId;
        updateUsage(payload.usage);
        if (!streamingAnswer) {
          removeLoadingMessage();
          state.messages.push({ role: "assistant", content: payload.response || "" });
          renderMessages();
        }
      } else if (eventName === "error") {
        throw new Error(payload.detail || "流式请求失败，请重试");
      }
    });
    if (!completed) {
      throw new Error("流式响应未正常结束，请重试");
    }
    await loadConversations(false);
  } catch (error) {
    removeLoadingMessage();
    if (streamingAnswer && state.messages[state.messages.length - 1]?.role === "assistant") {
      state.messages.pop();
      renderMessages();
    }
    elements.query.value = query;
    updateCount();
    setServiceStatus("error", "需要处理");
    showError(error instanceof Error ? error.message : TEXT.networkError);
  } finally {
    setPending(false);
    if (!elements.errorPanel.hidden) {
      setServiceStatus("error", "需要处理");
    }
    elements.query.focus();
  }
}

elements.composer.addEventListener("submit", (event) => {
  event.preventDefault();
  sendMessage(elements.query.value.trim());
});

elements.query.addEventListener("input", updateCount);

elements.query.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    elements.composer.requestSubmit();
  }
});

elements.clearButton.addEventListener("click", () => {
  if (state.pending) {
    return;
  }
  state.messages = [];
  state.lastQuery = "";
  clearError();
  renderMessages();
  elements.query.focus();
});

elements.newConversationButton.addEventListener("click", createConversation);

elements.retryButton.addEventListener("click", () => {
  if (state.lastQuery) {
    sendMessage(state.lastQuery, false);
  }
});

document.querySelectorAll("[data-prompt]").forEach((button) => {
  button.addEventListener("click", () => {
    elements.query.value = button.dataset.prompt || "";
    updateCount();
    elements.query.focus();
  });
});

window.addEventListener("agent-authenticated", () => {
  loadModelContext();
  loadMemories();
  loadLatestConversation();
});
window.addEventListener("agent-logged-out", () => {
  state.messages = [];
  state.conversationId = null;
  state.followStream = true;
  updateUsage(null);
  renderMessages();
});
elements.refreshMemories.addEventListener("click", loadMemories);

elements.messages.addEventListener("scroll", () => {
  if (!state.programmaticScroll) {
    state.followStream = isMessagesNearBottom();
  }
});

updateCount();
updateSessionCount();
updateUsage(null);
setupMetricTooltips();
