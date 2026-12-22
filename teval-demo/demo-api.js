// Web demo only: answers the app's /api/... requests inside the browser, in
// place of app.py and data_store.py. The rules here mirror data_store.py.
// Starting data comes from demo-data.js; anything a visitor saves is kept in
// that visitor's own browser (localStorage) and is never sent anywhere.
(() => {
  const D = window.DEMO_DATA;
  const KEY = "ratingApp.demo";
  let memory = null; // used when the browser blocks localStorage

  class ApiError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }

  // ---- storage: only evaluations the visitor added or changed ----
  function loadChanges() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY));
      if (saved && saved.version === D.version) return saved.evaluations;
    } catch {}
    return memory || {};
  }
  function saveChange(ev) {
    const changes = { ...loadChanges(), [ev.evaluation_id]: ev };
    memory = changes;
    try { localStorage.setItem(KEY, JSON.stringify({ version: D.version, evaluations: changes })); } catch {}
  }
  function allEvaluations() {
    const changes = loadChanges();
    const base = D.evaluations.map((e) => changes[e.evaluation_id] || e);
    const known = new Set(D.evaluations.map((e) => e.evaluation_id));
    return base.concat(Object.values(changes).filter((e) => !known.has(e.evaluation_id)));
  }

  // ---- helpers ----
  const text = (v) => (v === null || v === undefined ? "" : String(v).trim());
  const lower = (v) => text(v).toLowerCase();
  const now = () => {
    const d = new Date(), p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  };
  // Two decimals, rounding exact ties to even as Python does (2.125 -> 2.12).
  function average(scores) {
    if (!scores.length) return null;
    const x = scores.reduce((a, b) => a + b, 0) / scores.length;
    if (Number.isInteger(x * 8) && !Number.isInteger(x * 4)) {
      const down = Math.floor(x * 100);
      return (down % 2 === 0 ? down : down + 1) / 100;
    }
    return Number(x.toFixed(2));
  }
  const formalNumber = (name) => {
    const m = /formal\D*(\d+)/i.exec(name);
    return m ? Number(m[1]) : null;
  };
  const isRequired = (type, teacher) => {
    const n = formalNumber(type.evaluation_type);
    return n === null || n <= teacher.formals_required;
  };
  const publicTeacher = ({ school_id, ...t }) => t;

  function rater(username) {
    const wanted = lower(username).split("\\").pop().split("@")[0];
    const r = D.raters.find((x) => wanted && x.username === wanted);
    if (!r) {
      throw new ApiError(401, "You are not authorized to use this application. " +
        "Contact the application owner for access.");
    }
    return r;
  }
  const schoolTeachers = (r) => D.teachers.filter((t) => t.school_id === r.school_id);
  const visible = (r) => allEvaluations().filter((e) => e.school_id === r.school_id && e.school_year === r.school_year);

  function findVisible(r, id) {
    const e = allEvaluations().find((x) => x.evaluation_id === id);
    if (!e) throw new ApiError(404, `Evaluation ${id} not found.`);
    if (e.school_id !== r.school_id || e.school_year !== r.school_year) {
      throw new ApiError(403, "This evaluation is not available to you.");
    }
    return e;
  }

  // ---- reads ----
  function listEvaluations(r) {
    return visible(r).map((e) => {
      const scores = Object.values(e.ratings);
      return {
        evaluation_id: e.evaluation_id,
        teacher_name: D.teachers.find((t) => t.teacher_id === e.teacher_id).sort_name,
        teacher_id: e.teacher_id,
        rater_name: e.rater_name,
        evaluation_type: e.evaluation_type,
        is_mine: e.rater_id === r.rater_id,
        evaluation_date: e.evaluation_date,
        rated_count: scores.length,
        item_count: D.items.length,
        average: average(scores),
        updated_at: e.updated_at,
      };
    }).sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0));
  }

  function getEvaluation(r, id) {
    const e = findVisible(r, id);
    const mine = e.rater_id === r.rater_id;
    return {
      evaluation_id: id, school_year: e.school_year,
      teacher: publicTeacher(D.teachers.find((t) => t.teacher_id === e.teacher_id)),
      evaluation_type: e.evaluation_type, rater_name: e.rater_name,
      is_mine: mine, can_edit: mine, evaluation_date: e.evaluation_date,
      comments: e.comments, ratings: { ...e.ratings },
      created_at: e.created_at, updated_at: e.updated_at,
    };
  }

  function summary(r, from, scope) {
    const teachers = schoolTeachers(r), evals = visible(r);
    const done = (name) => new Set(evals.filter((e) => e.evaluation_type === name).map((e) => e.teacher_id));
    const completion = D.types.map((ty) => {
      const name = ty.evaluation_type;
      if (!ty.once_per_year) {
        return { evaluation_type: name, kind: "count", completed: evals.filter((e) => e.evaluation_type === name).length };
      }
      const ids = done(name);
      const required = teachers.filter((t) => ty.counts_toward_rating && isRequired(ty, t));
      const doneHere = teachers.filter((t) => ids.has(t.teacher_id)).length;
      const doneRequired = required.filter((t) => ids.has(t.teacher_id)).length;
      return {
        evaluation_type: name, kind: required.length ? "required" : "elective", required: required.length,
        completed: required.length ? doneRequired : doneHere,
        additional: required.length ? doneHere - doneRequired : 0,
      };
    });
    const requiredTypes = D.types.filter((ty) => ty.once_per_year && ty.counts_toward_rating);
    const complete = teachers.filter((t) =>
      requiredTypes.every((ty) => !isRequired(ty, t) || done(ty.evaluation_type).has(t.teacher_id))).length;

    const counting = new Set(D.types.filter((t) => t.counts_toward_rating).map((t) => t.evaluation_type));
    const chosen = evals.filter((e) => (scope !== "me" || e.rater_id === r.rater_id) &&
      (from === "all" || (from === "counting" && counting.has(e.evaluation_type)) || lower(e.evaluation_type) === lower(from)));
    const scoresFor = (itemId) => chosen.map((e) => e.ratings[itemId]).filter((s) => s !== undefined);
    const items = D.items.map((i) => ({ ...i, average: average(scoresFor(i.item_id)), count: scoresFor(i.item_id).length }));
    const standards = D.rubric.standards.map((st) => {
      const scores = D.items.filter((i) => i.standard_code === st.standard_code).flatMap((i) => scoresFor(i.item_id));
      return { ...st, average: average(scores), count: scores.length };
    });
    const all = D.items.flatMap((i) => scoresFor(i.item_id));
    return {
      school_name: r.school_name, school_year: r.school_year, teacher_count: teachers.length,
      teachers_complete: complete, completion, evaluation_count: chosen.length,
      score_count: all.length, overall_average: average(all), standards, items,
    };
  }

  // ---- writes ----
  function cleanRatings(ratings) {
    const clean = {};
    for (const [id, score] of Object.entries(ratings || {})) {
      if (!D.items.some((i) => String(i.item_id) === id)) throw new ApiError(400, `Unknown rating item ${id}.`);
      if (score === null || score === "") continue; // not yet rated
      if (![0, 1, 2, 3].includes(Number(score))) throw new ApiError(400, "Scores must be 0, 1, 2 or 3.");
      clean[id] = Number(score);
    }
    if (!Object.keys(clean).length) throw new ApiError(400, "Rate at least one item before saving.");
    return clean;
  }

  function checkType(r, teacher, requested) {
    const ty = D.types.find((t) => lower(t.evaluation_type) === lower(requested));
    if (!ty) throw new ApiError(400, "Choose the evaluation type.");
    const name = ty.evaluation_type;
    const have = allEvaluations().filter((e) => e.teacher_id === teacher.teacher_id && e.school_year === r.school_year);
    const prior = have.find((e) => e.evaluation_type === name);
    if (ty.once_per_year && prior) {
      throw new ApiError(409, `${teacher.name} already has a ${name} evaluation for ${r.school_year} ` +
        `(${prior.evaluation_date}, ${prior.rater_name}).`);
    }
    if (ty.requires && !have.some((e) => e.evaluation_type === ty.requires)) {
      throw new ApiError(400, `${teacher.name} needs a ${ty.requires} evaluation before a ${name}.`);
    }
    return name;
  }

  function createEvaluation(r, p) {
    const teacher = D.teachers.find((t) => t.teacher_id === Number(p.teacher_id));
    if (!teacher) throw new ApiError(400, "Choose a teacher to evaluate.");
    if (teacher.school_id !== r.school_id) throw new ApiError(403, "You can only evaluate teachers at your school.");
    const type = checkType(r, teacher, p.evaluation_type);
    const ratings = cleanRatings(p.ratings);
    const stamp = now();
    const id = Math.max(0, ...allEvaluations().map((e) => e.evaluation_id)) + 1;
    saveChange({
      evaluation_id: id, school_year: r.school_year, school_id: r.school_id, rater_id: r.rater_id,
      rater_name: r.name, teacher_id: teacher.teacher_id, evaluation_type: type,
      evaluation_date: stamp.slice(0, 10), comments: text(p.comments), ratings, created_at: stamp, updated_at: stamp,
    });
    return getEvaluation(r, id);
  }

  function updateEvaluation(r, id, p) {
    const e = findVisible(r, id);
    if (e.rater_id !== r.rater_id) {
      throw new ApiError(403, "You can view this evaluation, but only its rater can change it.");
    }
    if (p.updated_at && p.updated_at !== e.updated_at) {
      throw new ApiError(409, "This record was changed elsewhere after you opened it. Reload it to see the latest version.");
    }
    saveChange({ ...e, comments: text(p.comments), ratings: cleanRatings(p.ratings), updated_at: now() });
    return getEvaluation(r, id);
  }

  // ---- routing ----
  function handle(method, url, username, body) {
    const path = url.pathname.slice(url.pathname.indexOf("/api/"));
    if (path === "/api/rubric") return D.rubric;
    const r = rater(username);
    if (path === "/api/me") return { ...r, auth_mode: "demo" };
    if (path === "/api/items") return D.items;
    if (path === "/api/evaluation-types") return D.types;
    if (path === "/api/teachers") return schoolTeachers(r).map(publicTeacher);
    if (path === "/api/summary") {
      return summary(r, url.searchParams.get("ratings_from") || "counting", url.searchParams.get("rater") || "all");
    }
    if (path === "/api/evaluations") return method === "POST" ? createEvaluation(r, body) : listEvaluations(r);
    const m = /^\/api\/evaluations\/(\d+)$/.exec(path);
    if (m) return method === "PUT" ? updateEvaluation(r, Number(m[1]), body) : getEvaluation(r, Number(m[1]));
    throw new ApiError(404, "Not found.");
  }

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, options = {}) => {
    if (typeof input !== "string" || !input.startsWith("/api/")) return realFetch(input, options);
    const method = options.method || "GET";
    let status = method === "POST" ? 201 : 200, result;
    try {
      result = handle(method, new URL(input, "http://demo.local"), (options.headers || {})["X-Demo-User"],
        options.body ? JSON.parse(options.body) : {});
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      status = err.status;
      result = { error: err.message };
    }
    return new Response(JSON.stringify(result), { status, headers: { "Content-Type": "application/json" } });
  };

  document.getElementById("demo-reset")?.addEventListener("click", () => {
    if (!confirm("Remove the changes you made in this browser and start over with the original demo data?")) return;
    memory = null;
    try { localStorage.removeItem(KEY); } catch {}
    location.reload();
  });
})();
