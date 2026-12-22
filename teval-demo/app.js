// Rating App - browser UI. Talks only to the JSON API in app.py, so the
// storage behind it (Excel now, SQL Server later) can change freely.

const $ = (id) => document.getElementById(id);

const state = {
  username: null,     // demo sign-in; replaced by network login in production
  me: null,           // {rater_id, name, school_name, school_year, ...}
  items: [],          // rating items (rubric)
  teachers: [],       // teachers at the rater's school
  types: [],          // evaluation types (Formal 1, ..., Walk Through)
  rubric: null,       // {levels, items, notice} - readable before sign-in
  returnTo: null,     // {view, scrollY} to restore when leaving the rubric
  evaluations: [],    // evaluations at the rater's school, current school year
  editing: null,      // evaluation being viewed/edited (null = new)
  scores: {},         // item_id -> 0..3
  dirty: false,
  listMode: "teacher", // "teacher", "evaluation" or "summary"
};

// ---- API ------------------------------------------------------------------

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", "X-Demo-User": state.username || "" },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return body;
}

// ---- helpers --------------------------------------------------------------

function show(view) {
  for (const v of document.querySelectorAll(".view")) v.hidden = v.id !== `view-${view}`;
  window.scrollTo(0, 0);
}

function currentView() {
  return document.querySelector(".view:not([hidden])")?.id.replace("view-", "") || "signin";
}

let toastTimer;
function toast(message, bad = false) {
  const t = $("toast");
  t.textContent = message;
  t.className = bad ? "toast bad" : "toast";
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), bad ? 5000 : 2500);
}

function formatDate(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function remember(username) {
  try { username ? localStorage.setItem("ratingApp.user", username) : localStorage.removeItem("ratingApp.user"); } catch {}
}
function remembered() {
  try { return localStorage.getItem("ratingApp.user"); } catch { return null; }
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ---- sign in --------------------------------------------------------------

async function signIn(username) {
  state.username = username;
  state.me = await api("/api/me");
  remember(username);
  $("who-name").textContent = state.me.name;
  $("who").hidden = false;
  $("context").textContent = `${state.me.school_name} · School Year ${state.me.school_year}`;
  $("context").hidden = false;
  [state.items, state.teachers, state.types] = await Promise.all(
    [api("/api/items"), api("/api/teachers"), api("/api/evaluation-types"), loadRubric()]);
  $("list-type").innerHTML = '<option value="">All types</option>' + state.types.map((t) =>
    `<option value="${escapeHtml(t.evaluation_type)}">${escapeHtml(t.evaluation_type)}</option>`).join("");
  $("summary-from").innerHTML = '<option value="counting">Averages from Formal &amp; Summative</option>' +
    state.types.map((t) => `<option value="${escapeHtml(t.evaluation_type)}">Averages from ${escapeHtml(t.evaluation_type)} only</option>`).join("") +
    '<option value="all">Averages from all types (incl. walk-throughs)</option>';
  await openList();
}

function showSignIn(message) {
  state.username = state.me = null;
  $("who").hidden = $("context").hidden = true;
  $("signin-error").textContent = message || "";
  $("signin-error").hidden = !message;
  show("signin");
  $("username").focus();
}

$("signin-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const username = $("username").value.trim();
  if (!username) return;
  try {
    await signIn(username);
  } catch (err) {
    showSignIn(err.message);
  }
});

$("sign-out").addEventListener("click", () => {
  if (!confirmLeave()) return;
  state.dirty = false;
  remember(null);
  $("username").value = "";
  showSignIn();
});

// ---- list -----------------------------------------------------------------

async function openList() {
  state.dirty = false;
  state.evaluations = await api("/api/evaluations");
  renderList();
  show("list");
}

function renderList() {
  for (const b of document.querySelectorAll(".mode-switch button")) {
    b.setAttribute("aria-selected", String(b.dataset.mode === state.listMode));
  }
  for (const el of document.querySelectorAll(".teacher-mode")) el.hidden = state.listMode !== "teacher";
  for (const el of document.querySelectorAll(".eval-mode")) el.hidden = state.listMode !== "evaluation";
  for (const el of document.querySelectorAll(".summary-mode")) el.hidden = state.listMode !== "summary";
  if (state.listMode === "teacher") renderTeacherList();
  else if (state.listMode === "evaluation") renderEvaluationList();
  else loadSummary().catch((err) => toast(err.message, true));
}

// ---- summary ------------------------------------------------------------------

async function loadSummary() {
  const params = new URLSearchParams({ ratings_from: $("summary-from").value || "counting",
                                       rater: $("summary-rater").value });
  const s = await api(`/api/summary?${params}`);
  if (state.listMode === "summary") renderSummary(s);
}

function renderSummary(s) {
  const pct = (n, d) => (d ? Math.round((100 * n) / d) : 0);
  const fmt = (v) => (v === null || v === undefined ? "—" : v.toFixed(2));
  const walks = s.completion.filter((c) => c.kind === "count").reduce((n, c) => n + c.completed, 0);
  const fromLabel = $("summary-from").selectedOptions[0]?.text.replace(/^Averages from /, "") || "";
  const whose = $("summary-rater").value === "me" ? "your evaluations" : "all raters";

  const progress = s.completion.filter((c) => c.kind !== "count").map((c) => {
    if (c.kind === "elective") {
      return `<div class="progress-row"><b>${escapeHtml(c.evaluation_type)}</b>
        <span class="muted small">Elective, added as needed</span>
        <span class="count">${c.completed} completed</span></div>`;
    }
    const p = pct(c.completed, c.required);
    return `<div class="progress-row" title="${escapeHtml(c.evaluation_type)}: ${c.completed} of ${c.required} required (${p}%)">
      <b>${escapeHtml(c.evaluation_type)}</b>
      <div class="meter" role="meter" aria-valuemin="0" aria-valuemax="${c.required}" aria-valuenow="${c.completed}"
           aria-label="${escapeHtml(c.evaluation_type)} completion"><span style="width:${p}%"></span></div>
      <span class="count">${c.completed} of ${c.required} teachers · ${p}%
        ${c.additional ? `<small>+${c.additional} additional (not required)</small>` : ""}</span>
    </div>`;
  }).join("");

  const barRow = (label, title, avgValue, count) => `
    <div class="item-row" title="${escapeHtml(title)}: average ${fmt(avgValue)} from ${count} rating${count === 1 ? "" : "s"}">
      <span>${label}</span>
      <div class="track">${avgValue === null ? "" : `<span class="bar" style="width:${(100 * avgValue) / 3}%"></span>`}</div>
      <span class="val">${fmt(avgValue)}<small>${count} rating${count === 1 ? "" : "s"}</small></span>
    </div>`;
  const axis = '<div class="axis" aria-hidden="true"><span></span><span class="ticks"><span>0</span><span>1</span><span>2</span><span>3</span></span><span></span></div>';
  const standardRows = (s.standards || []).map((st) =>
    barRow(`<b>${escapeHtml(st.standard_code)}</b> ${escapeHtml(st.standard_name)}`,
           `Standard ${st.standard_code}: ${st.standard_name}`, st.average, st.count)).join("");
  const items = s.items.map((i, n) => {
    const heading = i.standard_code && i.standard_code !== s.items[n - 1]?.standard_code
      ? `<div class="std-sub">${standardTitle(i)}</div>` : "";
    return heading + barRow(`${codeBadge(i)}${escapeHtml(i.item_text)}`, `${i.item_code} ${i.item_text}`, i.average, i.count);
  }).join("");

  $("eval-list").innerHTML = `<div class="summary">
    <div class="tiles">
      <div class="card tile hero">
        <span class="label">Overall average rating</span>
        <span class="value">${fmt(s.overall_average)}</span>
        <span class="sub">Scale 0–3 · ${s.score_count} ratings from ${s.evaluation_count} evaluation${s.evaluation_count === 1 ? "" : "s"} · ${escapeHtml(fromLabel)}, ${whose}</span>
      </div>
      <div class="card tile">
        <span class="label">Teachers fully complete</span>
        <span class="value">${s.teachers_complete} of ${s.teacher_count}</span>
        <span class="sub">All required formals + Summative</span>
      </div>
      <div class="card tile">
        <span class="label">Walk Throughs</span>
        <span class="value">${walks}</span>
        <span class="sub">Supporting, not counted in ratings</span>
      </div>
    </div>
    <section class="card">
      <h3>Evaluation progress</h3>
      <p class="muted small">Teachers at ${escapeHtml(s.school_name)} with each required evaluation done, ${escapeHtml(s.school_year)}, all raters</p>
      ${progress}
    </section>
    ${standardRows ? `<section class="card">
      <h3>Average rating by standard</h3>
      <p class="muted small">${escapeHtml(fromLabel)}, ${whose}</p>
      ${axis}
      ${standardRows}
    </section>` : ""}
    <section class="card">
      <h3>Average rating by component</h3>
      <p class="muted small">${escapeHtml(fromLabel)}, ${whose}</p>
      ${axis}
      ${items}
    </section>
  </div>`;
}

// ---- teacher search ---------------------------------------------------------

// Each typed word must match the START of a word in "Last, First", so "ward"
// finds Ward but not Howard. A name picked from the suggestions matches exactly.
function nameMatches(name, query) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (state.teachers.some((t) => t.sort_name.toLowerCase() === q)) return name.toLowerCase() === q;
  const words = name.toLowerCase().split(/[^a-z0-9'-]+/).filter(Boolean);
  return q.split(/[\s,]+/).filter(Boolean).every((part) => words.some((w) => w.startsWith(part)));
}

// Suggestion drop-down under a search box: type, then tap a name (or use the
// arrow keys and Enter) to show just that teacher.
function teacherSearch(input, list) {
  let matches = [];
  let active = -1;
  const close = () => { list.hidden = true; input.setAttribute("aria-expanded", "false"); active = -1; };
  const pick = (t) => { input.value = t.sort_name; close(); renderList(); };
  const highlight = () => {
    [...list.children].forEach((li, i) => li.setAttribute("aria-selected", String(i === active)));
    if (active >= 0) list.children[active].scrollIntoView({ block: "nearest" });
  };
  const open = () => {
    const q = input.value.trim();
    matches = q ? state.teachers.filter((t) => nameMatches(t.sort_name, q)).slice(0, 8) : [];
    const exact = matches.length === 1 && matches[0].sort_name.toLowerCase() === q.toLowerCase();
    if (!matches.length || exact) return close();
    list.innerHTML = matches.map((t, i) =>
      `<li role="option" id="${list.id}-${i}" aria-selected="false" data-i="${i}">${escapeHtml(t.sort_name)}</li>`).join("");
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    active = -1;
  };
  input.addEventListener("input", () => { open(); renderList(); });
  input.addEventListener("focus", open);
  input.addEventListener("blur", () => setTimeout(close, 150));
  input.addEventListener("keydown", (e) => {
    if (list.hidden) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      active = (active + (e.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
      highlight();
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(matches[Math.max(active, 0)]);
    } else if (e.key === "Escape") {
      close();
    }
  });
  // mousedown (not click) so the pick happens before the input loses focus.
  list.addEventListener("mousedown", (e) => {
    const li = e.target.closest("li");
    if (li) { e.preventDefault(); pick(matches[Number(li.dataset.i)]); }
  });
}

// ---- by-teacher snapshot ----------------------------------------------------

// "Formal 1", "Formal Observation 2" -> 1, 2; anything else -> null.
function formalNumber(name) {
  const m = /formal\D*(\d+)/i.exec(name);
  return m ? Number(m[1]) : null;
}

// Formals up to the teacher's formals_required, plus other required types (Summative).
function requiredTypes(teacher) {
  return state.types.filter((t) => t.once_per_year && t.counts_toward_rating &&
    (formalNumber(t.evaluation_type) === null || formalNumber(t.evaluation_type) <= teacher.formals_required));
}

function evaluationChip(e, label) {
  const avg = e.average ?? "—";
  return `<button type="button" class="chip done${e.is_mine ? "" : " others"}" data-id="${e.evaluation_id}"
      title="${e.is_mine ? "Open to edit" : "View only — " + escapeHtml(e.rater_name)}">
    <b>${escapeHtml(label)}</b>
    <span>${formatDate(e.evaluation_date)} · ${e.is_mine ? "You" : escapeHtml(e.rater_name)}</span>
    <span>Avg ${avg} · ${e.rated_count}/${e.item_count} rated</span>
  </button>`;
}

function renderTeacherList() {
  const q = $("teacher-search").value;
  const showAll = $("show-all-teachers").checked;
  const evalsByTeacher = new Map();
  for (const e of state.evaluations) {
    if (!evalsByTeacher.has(e.teacher_id)) evalsByTeacher.set(e.teacher_id, []);
    evalsByTeacher.get(e.teacher_id).push(e);
  }
  const teachers = state.teachers.filter((t) =>
    (showAll || evalsByTeacher.has(t.teacher_id)) && nameMatches(t.sort_name, q));
  const list = $("eval-list");
  if (!teachers.length) {
    list.innerHTML = `<div class="empty card">${q ? "No teachers match." :
      "No evaluations yet this school year. Tap “New evaluation”, or include teachers with no evaluations."}</div>`;
    return;
  }
  list.innerHTML = teachers.map((t) => {
    const evals = (evalsByTeacher.get(t.teacher_id) || [])
      .sort((a, b) => a.evaluation_date.localeCompare(b.evaluation_date) || a.evaluation_id - b.evaluation_id);
    const done = new Map(evals.map((e) => [e.evaluation_type, e]));
    const required = requiredTypes(t);
    const missing = required.filter((rt) => !done.has(rt.evaluation_type));
    const status = missing.length
      ? `<span class="status">Needs: ${missing.map((m) => escapeHtml(m.evaluation_type)).join(", ")}</span>`
      : '<span class="status complete">✓ Complete</span>';

    // Every completed evaluation in date order (evals is already sorted by date),
    // then the required ones not yet started, in type order.
    const completed = evals.map((e) => {
      const chip = evaluationChip(e, e.evaluation_type);
      return typeInfo(e.evaluation_type)?.once_per_year ? chip : chip.replace('class="chip done', 'class="chip walk');
    });
    const pending = required.filter((ty) => !done.has(ty.evaluation_type)).map((ty) => {
      const blocked = ty.requires && !done.has(ty.requires);
      return `<button type="button" class="chip pending" data-new-teacher="${t.teacher_id}"
          data-new-type="${escapeHtml(ty.evaluation_type)}" ${blocked ? "disabled" : ""}
          title="${blocked ? `Needs ${escapeHtml(ty.requires)} first` : "Start this evaluation"}">
        <b>${escapeHtml(ty.evaluation_type)}</b>
        <span>${blocked ? `Needs ${escapeHtml(ty.requires)} first` : "Not started — tap to begin"}</span>
      </button>`;
    });

    const formals = `${t.formals_required} formal${t.formals_required === 1 ? "" : "s"} required`;
    return `<div class="teacher-row card">
      <div class="tr-head">
        <span class="name">${escapeHtml(t.sort_name)}<span class="meta">${formals}</span></span>
        ${status}
      </div>
      <div class="chips">${completed.join("")}${pending.join("")}</div>
    </div>`;
  }).join("");
}

// ---- by-evaluation list -------------------------------------------------------

function renderEvaluationList() {
  const scope = $("list-scope").value;
  const type = $("list-type").value;
  const q = $("list-search").value;
  const rows = state.evaluations.filter((e) => (scope === "all" || e.is_mine) &&
    (!type || e.evaluation_type === type) && nameMatches(e.teacher_name, q));
  const list = $("eval-list");
  if (!rows.length) {
    const none = scope === "mine" && !q && !type
      ? "You have no evaluations this school year. Tap “New evaluation” to start one."
      : "No evaluations match.";
    list.innerHTML = `<div class="empty card">${none}</div>`;
    return;
  }
  list.innerHTML = rows.map((e) => `
    <button type="button" class="eval-row" data-id="${e.evaluation_id}">
      <span class="name">${escapeHtml(e.teacher_name)}${e.is_mine ? "" : '<span class="tag">View only</span>'}</span>
      <span class="score">${e.average ?? "—"}</span>
      <span class="sub">${typeTag(e.evaluation_type)}${formatDate(e.evaluation_date)} · ${e.is_mine ? "You" : escapeHtml(e.rater_name)}</span>
      <span class="sub">${e.rated_count}/${e.item_count} rated</span>
    </button>`).join("");
}

$("list-scope").addEventListener("change", renderList);
teacherSearch($("teacher-search"), $("teacher-search-list"));
$("show-all-teachers").addEventListener("change", renderList);
$("summary-from").addEventListener("change", renderList);
$("summary-rater").addEventListener("change", renderList);
for (const b of document.querySelectorAll(".mode-switch button")) {
  b.addEventListener("click", () => {
    state.listMode = b.dataset.mode;
    try { localStorage.setItem("ratingApp.listMode", state.listMode); } catch {}
    renderList();
  });
}
try { state.listMode = localStorage.getItem("ratingApp.listMode") || "teacher"; } catch {}
$("list-type").addEventListener("change", renderList);
teacherSearch($("list-search"), $("list-search-list"));
$("eval-list").addEventListener("click", (e) => {
  const open = e.target.closest("[data-id]");
  const start = e.target.closest("[data-new-teacher]");
  if (open) openForm(Number(open.dataset.id)).catch((err) => toast(err.message, true));
  else if (start && !start.disabled) {
    openForm(null, { teacherId: start.dataset.newTeacher, type: start.dataset.newType });
  }
});
$("new-eval").addEventListener("click", () => openForm(null));

// ---- form -----------------------------------------------------------------

async function openForm(evaluationId, preset = null) {
  const ev = evaluationId ? await api(`/api/evaluations/${evaluationId}`) : null;
  const editable = !ev || ev.can_edit;
  state.editing = ev;
  state.scores = ev ? { ...ev.ratings } : {};

  $("form-title").textContent = !ev ? "New evaluation"
    : `${editable ? "Edit" : "View"} ${ev.evaluation_type || "evaluation"}`;
  $("form-meta").textContent = ev
    ? `Record #${ev.evaluation_id} · School Year ${ev.school_year} · Evaluated ${formatDate(ev.evaluation_date)} by ${ev.rater_name} · Last saved ${new Date(ev.updated_at).toLocaleString()}`
    : `School Year ${state.me.school_year} · Rater ${state.me.name} · Today's date is recorded when you save.`;
  $("view-only").hidden = editable;
  $("view-only").textContent = editable ? "" : `View only — this evaluation belongs to ${ev.rater_name}.`;
  $("form-error").hidden = true;

  // Teacher and type are chosen once, when the evaluation is created.
  $("teacher-pick").hidden = !!ev;
  $("teacher-name").hidden = !ev;
  if (ev) {
    $("teacher-name").innerHTML = `${escapeHtml(ev.teacher.name)} ${typeTag(ev.evaluation_type)}`;
    renderTeacherDetails(ev.teacher);
    renderHistory(ev.teacher.teacher_id, ev.evaluation_id);
  } else {
    $("teacher-select").innerHTML = '<option value="">Choose a teacher…</option>' +
      state.teachers.map((t) => `<option value="${t.teacher_id}">${escapeHtml(t.sort_name)}</option>`).join("");
    renderTeacherDetails(null);
    renderHistory(null);
    renderTypeOptions(null);
    if (preset) {
      $("teacher-select").value = preset.teacherId;
      $("teacher-select").dispatchEvent(new Event("change"));
      $("type-select").value = preset.type;
      updateTypeNote();
    }
  }
  updateTypeNote();

  $("comments").value = ev ? ev.comments : "";
  $("comments").disabled = !editable;
  $("save").hidden = !editable;
  document.querySelector(".rate-hint").hidden = !editable;
  renderItems(editable);

  state.dirty = false;
  show("form");
}

function renderTeacherDetails(teacher) {
  $("teacher-details").innerHTML = teacher
    ? teacher.details.map((d) => `<div><dt>${escapeHtml(d.label)}</dt><dd>${escapeHtml(d.value) || "—"}</dd></div>`).join("")
    : "";
}

$("teacher-select").addEventListener("change", (e) => {
  const id = Number(e.target.value) || null;
  renderTeacherDetails(state.teachers.find((t) => t.teacher_id === id) || null);
  renderHistory(id);
  renderTypeOptions(id);
});

$("type-select").addEventListener("change", updateTypeNote);

// ---- evaluation types -------------------------------------------------------

function typeInfo(name) {
  return state.types.find((t) => t.evaluation_type === name);
}

function typeTag(name) {
  if (!name) return "";
  const t = typeInfo(name);
  return `<span class="tag type${t && !t.counts_toward_rating ? " supporting" : ""}">${escapeHtml(name)}</span>`;
}

function currentType() {
  return state.editing ? state.editing.evaluation_type : $("type-select").value;
}

function updateTypeNote() {
  const t = typeInfo(currentType());
  $("walk-through-note").hidden = !t || t.counts_toward_rating;
}

function teacherHistory(teacherId) {
  return state.evaluations.filter((e) => e.teacher_id === teacherId)
    .sort((a, b) => a.evaluation_date.localeCompare(b.evaluation_date) || a.evaluation_id - b.evaluation_id);
}

function renderHistory(teacherId, currentId) {
  const box = $("teacher-history");
  box.hidden = !teacherId;
  if (!teacherId) return;
  const rows = teacherHistory(teacherId);
  box.innerHTML = `<h3>This school year so far</h3>` + (rows.length
    ? `<ul>${rows.map((e) => `<li>${typeTag(e.evaluation_type)}${formatDate(e.evaluation_date)} · ` +
        `${e.is_mine ? "You" : escapeHtml(e.rater_name)}${e.evaluation_id === currentId ? ' <span class="muted">(this one)</span>' : ""}</li>`).join("")}</ul>`
    : '<p class="muted">No evaluations yet.</p>');
}

// Mirror the server's rules so unavailable types are greyed out with a reason.
function renderTypeOptions(teacherId) {
  const done = new Map(teacherId ? teacherHistory(teacherId).map((e) => [e.evaluation_type, e]) : []);
  $("type-select").innerHTML = '<option value="">Choose a type…</option>' + state.types.map((t) => {
    let why = "";
    if (t.once_per_year && done.has(t.evaluation_type)) {
      const d = done.get(t.evaluation_type);
      why = `done ${formatDate(d.evaluation_date)}, ${d.is_mine ? "you" : d.rater_name}`;
    } else if (t.requires && !done.has(t.requires)) {
      why = `needs ${t.requires} first`;
    }
    return `<option value="${escapeHtml(t.evaluation_type)}"${why ? " disabled" : ""}>` +
      `${escapeHtml(t.evaluation_type)}${why ? ` — ${escapeHtml(why)}` : ""}</option>`;
  }).join("");
  $("type-select").disabled = !teacherId;
  updateTypeNote();
}

function renderItems(editable) {
  const levels = state.rubric?.levels || [];
  $("scale-key").innerHTML = levels.map((l) => `<li><b>${l.score}</b> ${escapeHtml(l.label)}</li>`).join("") +
    '<li><button type="button" class="link" data-rubric-item="">Full rubric</button></li>';
  $("items").innerHTML = state.items.map((item, n) => {
    const desc = rubricItem(item.item_id)?.descriptors || {};
    const heading = item.standard_code && item.standard_code !== state.items[n - 1]?.standard_code
      ? `<li class="std-head">${standardTitle(item)}</li>` : "";
    return `${heading}
    <li class="item">
      <span class="item-text">${codeBadge(item)}${escapeHtml(item.item_text)}
        <button type="button" class="link rubric-jump" data-rubric-item="${item.item_id}"
          aria-label="Rubric for ${escapeHtml(item.item_code || item.item_text)}">Rubric</button></span>
      <span class="scores" role="group" aria-label="Score for ${escapeHtml(item.item_text)}">
        ${[0, 1, 2, 3].map((n) => `<button type="button" data-item="${item.item_id}" data-score="${n}"
          title="${escapeHtml(`${n} – ${levelLabel(n)}: ${desc[n] || ""}`)}"
          aria-pressed="${state.scores[item.item_id] === n}" ${editable ? "" : "disabled"}>${n}</button>`).join("")}
      </span>
    </li>`;
  }).join("");
  updateSummary();
}

// ---- scoring rubric ------------------------------------------------------------

function codeBadge(item) {
  return item.item_code ? `<span class="code">${escapeHtml(item.item_code)}</span>` : "";
}

function standardTitle(item) {
  return `Standard ${escapeHtml(item.standard_code)}: ${escapeHtml(item.standard_name)}`;
}

function rubricItem(itemId) {
  return state.rubric?.items.find((i) => i.item_id === Number(itemId));
}

function levelLabel(score) {
  return state.rubric?.levels.find((l) => l.score === score)?.label || "";
}

async function loadRubric() {
  if (!state.rubric) state.rubric = await api("/api/rubric");
  return state.rubric;
}

function renderRubric() {
  const r = state.rubric;
  $("rubric-notice").hidden = !r.notice;
  $("rubric-notice").textContent = r.notice;
  const groups = (r.standards.length ? r.standards : [{ standard_code: "" }]).map((st) => ({
    st, items: r.items.filter((i) => !st.standard_code || i.standard_code === st.standard_code),
  })).filter((g) => g.items.length);
  $("rubric-toc").innerHTML = groups.map((g) => `
    <div class="toc-group">${g.st.standard_code ? `<b>${standardTitle(g.items[0])}</b>` : ""}
      ${g.items.map((i) => `<a href="#rubric-item-${i.item_id}" data-rubric-item="${i.item_id}"
          title="${escapeHtml(i.item_text)}">${escapeHtml(i.item_code || i.item_text)}</a>`).join("")}
    </div>`).join("");
  $("rubric-levels").innerHTML = r.levels.map((l) => `
    <div class="level"><div class="level-head"><span class="score-badge">${l.score}</span><b>${escapeHtml(l.label)}</b></div>
      <p>${escapeHtml(l.description)}</p></div>`).join("");
  $("rubric-items").innerHTML = r.items.map((i, n) => `
    ${i.standard_code && i.standard_code !== r.items[n - 1]?.standard_code ? `<h3 class="std-title">${standardTitle(i)}</h3>` : ""}
    <section class="card rubric-item" id="rubric-item-${i.item_id}" tabindex="-1">
      <h3>${codeBadge(i)}${escapeHtml(i.item_text)}</h3>
      <div class="levels">${r.levels.map((l) => `
        <div class="level"><div class="level-head"><span class="score-badge">${l.score}</span><b>${escapeHtml(l.label)}</b></div>
          <p>${escapeHtml(i.descriptors[l.score] || "No description yet.")}</p></div>`).join("")}
      </div>
    </section>`).join("");
}

// Open the rubric (optionally at one component); Back restores the page and
// scroll position you came from, including an unsaved evaluation form.
async function openRubric(itemId) {
  await loadRubric();
  const from = currentView();
  if (from !== "rubric") state.returnTo = { view: from, scrollY: window.scrollY };
  renderRubric();
  show("rubric");
  const target = itemId && $(`rubric-item-${itemId}`);
  if (target) {
    target.scrollIntoView({ block: "start" }); // scroll-margin-top clears the sticky header
    target.focus({ preventScroll: true });
  }
}

$("rubric-link").addEventListener("click", () => openRubric(null).catch((err) => toast(err.message, true)));
$("rubric-back").addEventListener("click", () => {
  const back = state.returnTo || { view: state.me ? "list" : "signin", scrollY: 0 };
  show(back.view);
  window.scrollTo(0, back.scrollY);
});
document.addEventListener("click", (e) => {
  const link = e.target.closest("[data-rubric-item]");
  if (!link) return;
  e.preventDefault();
  if (link.closest("#rubric-toc")) {
    const target = $(`rubric-item-${link.dataset.rubricItem}`);
    target.scrollIntoView({ block: "start" });
  } else {
    openRubric(link.dataset.rubricItem).catch((err) => toast(err.message, true));
  }
});

$("items").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-score]");
  if (!btn || btn.disabled) return;
  const item = btn.dataset.item;
  const score = Number(btn.dataset.score);
  state.scores[item] = state.scores[item] === score ? null : score; // tap again to clear
  for (const b of btn.parentElement.children) b.setAttribute("aria-pressed", String(state.scores[item] === Number(b.dataset.score)));
  state.dirty = true;
  updateSummary();
});

function updateSummary() {
  const vals = state.items.map((i) => state.scores[i.item_id]).filter((v) => v !== null && v !== undefined);
  const avg = vals.length ? (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2) : "—";
  $("rating-summary").textContent = `${vals.length} of ${state.items.length} items rated · average ${avg}`;
}

$("eval-form").addEventListener("input", () => (state.dirty = true));

function confirmLeave() {
  return !state.dirty || confirm("You have unsaved changes. Leave without saving?");
}

$("cancel").addEventListener("click", () => {
  if (confirmLeave()) openList().catch((err) => toast(err.message, true));
});

window.addEventListener("beforeunload", (e) => {
  if (state.dirty) { e.preventDefault(); e.returnValue = ""; }
});

$("eval-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("form-error");
  err.hidden = true;
  const ev = state.editing;

  const fail = (message) => { err.textContent = message; err.hidden = false; };
  if (!ev && !$("teacher-select").value) return fail("Choose the teacher being evaluated.");
  if (!ev && !$("type-select").value) return fail("Choose the evaluation type.");
  const rated = state.items.filter((i) => state.scores[i.item_id] != null).length;
  if (!rated) return fail("Rate at least one item before saving.");
  // Walk-throughs focus on a few components, so partial ratings are expected.
  const partialExpected = !typeInfo(currentType())?.counts_toward_rating;
  if (!partialExpected && rated < state.items.length &&
      !confirm(`${state.items.length - rated} item(s) are not rated yet. Save anyway?`)) return;

  const payload = {
    comments: $("comments").value,
    ratings: Object.fromEntries(state.items.map((i) => [i.item_id, state.scores[i.item_id] ?? null])),
  };
  if (ev) payload.updated_at = ev.updated_at;
  else Object.assign(payload, { teacher_id: Number($("teacher-select").value), evaluation_type: $("type-select").value });

  $("save").disabled = true;
  try {
    await api(ev ? `/api/evaluations/${ev.evaluation_id}` : "/api/evaluations",
      { method: ev ? "PUT" : "POST", body: JSON.stringify(payload) });
    toast("Saved");
    await openList();
  } catch (ex) {
    err.textContent = ex.message;
    err.hidden = false;
  } finally {
    $("save").disabled = false;
  }
});

// ---- start ----------------------------------------------------------------

// With network login the server already knows who this is; in the demo it
// uses the remembered username, and falls back to the sign-in page.
(async () => {
  try {
    await signIn(remembered() || "");
  } catch (err) {
    if (err.status !== 401) return toast(`Can't reach the Rating App server: ${err.message}`, true);
    remember(null);
    showSignIn();
  }
})();
