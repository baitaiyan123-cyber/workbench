const authState = { mode: "login", user: null };
const authElements = {
  view: document.querySelector("#auth-view"),
  chat: document.querySelector("#chat-view"),
  title: document.querySelector("#auth-title"),
  subtitle: document.querySelector("#auth-subtitle"),
  form: document.querySelector("#auth-form"),
  email: document.querySelector("#auth-email"),
  password: document.querySelector("#auth-password"),
  confirm: document.querySelector("#auth-confirm-password"),
  confirmLabel: document.querySelector("#confirm-password-label"),
  submit: document.querySelector("#auth-submit"),
  switch: document.querySelector("#auth-switch"),
  error: document.querySelector("#auth-error"),
};

async function getCurrentUser() {
  const response = await fetch("/auth/me", { credentials: "same-origin" });
  if (!response.ok) return null;
  return response.json();
}

async function authRequest(path, body) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.detail || TEXT.networkError);
  return payload;
}

async function register(email, password, confirmPassword) {
  return authRequest("/auth/register", { email, password, confirm_password: confirmPassword });
}

async function login(email, password) {
  return authRequest("/auth/login", { email, password });
}

async function logout() {
  await fetch("/auth/logout", { method: "POST", credentials: "same-origin" });
  authState.user = null;
  window.dispatchEvent(new CustomEvent("agent-logged-out"));
  showView("login");
}

function showView(viewName) {
  authState.mode = viewName === "register" ? "register" : "login";
  const isRegister = authState.mode === "register";
  authElements.view.hidden = Boolean(authState.user);
  authElements.chat.hidden = !authState.user;
  authElements.title.textContent = isRegister ? TEXT.register : TEXT.login;
  authElements.subtitle.textContent = isRegister ? "创建账号后开始使用智能助手" : "登录后管理你的会话和长期记忆";
  authElements.submit.textContent = isRegister ? TEXT.register : TEXT.login;
  authElements.confirm.hidden = !isRegister;
  authElements.confirmLabel.hidden = !isRegister;
  authElements.password.autocomplete = isRegister ? "new-password" : "current-password";
  authElements.switch.textContent = isRegister ? "已有账号？返回登录" : "还没有账号？立即注册";
  authElements.error.hidden = true;
}

function showChat(user) {
  authState.user = user;
  showView("login");
  document.querySelector("#user-email").textContent = user.email;
  window.dispatchEvent(new CustomEvent("agent-authenticated"));
}

authElements.switch.addEventListener("click", () => showView(authState.mode === "login" ? "register" : "login"));
authElements.form.addEventListener("submit", async (event) => {
  event.preventDefault();
  authElements.submit.disabled = true;
  authElements.error.hidden = true;
  try {
    const user = authState.mode === "register"
      ? await register(authElements.email.value, authElements.password.value, authElements.confirm.value)
      : await login(authElements.email.value, authElements.password.value);
    showChat(user);
  } catch (error) {
    authElements.error.textContent = error.message || TEXT.networkError;
    authElements.error.hidden = false;
  } finally {
    authElements.submit.disabled = false;
  }
});

document.querySelector("#logout-button").addEventListener("click", logout);
getCurrentUser().then((user) => {
  if (user) showChat(user);
  else showView("login");
});
