// The only JavaScript in EIOS Cloud.
//
// Why it exists: a website hosted on Vercel can't reach the Ollama running on
// YOUR laptop - but your browser can. So this file lets the browser:
//   1. check whether Ollama is running on this computer,
//   2. send it the question and get back a query plan (JSON),
//   3. hand the plan to the Python server, which writes and runs the SQL and
//      sends back the finished answer as HTML.
// If the plan can't express the question, the model writes SQL itself and the
// server runs it read-only. Everything else happens in Python (api/index.py).

const OLLAMA = "http://localhost:11434";
const answers = document.getElementById("answers");
const form = document.getElementById("ask-form");
const input = document.getElementById("question");
const status = document.getElementById("engine-status");
const modelSelect = document.getElementById("model");

// Ask Ollama a question. `format` (optional) is a JSON schema the reply must follow.
async function askModel(messages, format) {
  const body = { model: modelSelect.value, messages, stream: false, keep_alive: "30m", options: { temperature: 0, num_ctx: 8192 } };
  if (format) body.format = format;
  const r = await fetch(`${OLLAMA}/api/chat`, { method: "POST", body: JSON.stringify(body) });
  return (await r.json()).message.content;
}

// POST JSON to our Python server.
async function post(url, data) {
  return fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
}

// 1. Is Ollama running here? List its local models (cloud models are skipped).
async function findOllama() {
  try {
    const r = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(2500) });
    const models = (await r.json()).models.map((m) => m.name).filter((n) => !n.includes("cloud"));
    if (!models.length) { status.textContent = "Ollama is running but has no local model. Run: ollama pull qwen2.5-coder:3b"; return; }
    models.sort((a, b) => (b.startsWith("qwen2.5-coder") ? 1 : 0) - (a.startsWith("qwen2.5-coder") ? 1 : 0));
    modelSelect.innerHTML = models.map((m) => `<option>${m}</option>`).join("");
    document.getElementById("model-row").style.display = "block";
    const radio = document.getElementById("engine-ollama");
    radio.disabled = false;
    radio.checked = true;                    // use Ollama by default when it's available
    status.innerHTML = "<b>Ollama found on this computer.</b> Questions go to your local model.";
  } catch {
    status.textContent = "Ollama isn't reachable from this browser, so the built-in rules are used.";
  }
}

// 2 + 3. Answer one question with the local model.
async function answerWithOllama(question) {
  answers.insertAdjacentHTML("afterbegin", `<div class="card answer working" id="working">${modelSelect.value} is reading the question on your computer…</div>`);
  const working = document.getElementById("working");
  try {
    const prompts = await (await fetch("/api/ollama/prompts")).json();

    // Step A: the model fills in the query plan.
    const plan = JSON.parse(await askModel(
      [{ role: "system", content: prompts.plan_prompt }, { role: "user", content: question }], prompts.plan_schema));
    working.textContent = "Python is writing the SQL from the KPI definitions…";
    let r = await post("/api/ollama/plan", { question, plan, model: modelSelect.value });

    // Step B (only if needed): the plan can't express it, so the model writes SQL itself.
    if (r.headers.get("content-type").includes("json")) {
      working.textContent = "That needs custom SQL - the model is writing it…";
      const messages = [{ role: "system", content: prompts.sql_prompt }, { role: "user", content: question }];
      for (let attempt = 0; attempt < 3; attempt++) {
        const sql = await askModel(messages);
        r = await post("/api/ollama/sql", { question, sql, plan, model: modelSelect.value });
        if (!r.headers.get("content-type").includes("json")) break;          // got an answer
        const err = (await r.json()).error;
        messages.push({ role: "assistant", content: sql }, { role: "user", content: `That failed: ${err}. Reply with a corrected query only.` });
        if (attempt === 2) throw new Error(err);
      }
    }
    working.outerHTML = await r.text();       // the server sends the finished answer card as HTML
  } catch (e) {
    working.innerHTML = `<span class="error">Ollama step failed: ${e.message}</span>`;
  }
}

// Answer with the Ollama on the server (only if the site owner set one up).
async function answerOnServer(question) {
  answers.insertAdjacentHTML("afterbegin", `<div class="card answer working" id="working">Asking the server's Ollama…</div>`);
  const r = await fetch("/api/ollama/server", { method: "POST", body: new URLSearchParams({ question }) });
  document.getElementById("working").outerHTML = await r.text();
}

// Built-in rules = a normal form submit (no JavaScript needed). Ollama = handled here.
form.addEventListener("submit", (event) => {
  const engine = document.querySelector("input[name=engine]:checked").value;
  if (engine === "builtin") return;
  event.preventDefault();
  const q = input.value.trim();
  if (!q) return;
  if (engine === "ollama") answerWithOllama(q);
  else answerOnServer(q);
});

// Example chips: fill the box and ask with whichever engine is selected.
document.querySelectorAll("[data-question]").forEach((chip) => chip.addEventListener("click", (event) => {
  if (document.querySelector("input[name=engine]:checked").value === "builtin") return;
  event.preventDefault();
  input.value = chip.dataset.question;
  form.requestSubmit();
}));

findOllama();
