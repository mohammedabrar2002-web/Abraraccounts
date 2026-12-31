import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged, setPersistence, browserSessionPersistence } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import { getFirestore, collection, doc, addDoc, setDoc, updateDoc, deleteDoc, getDocs, onSnapshot, writeBatch } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";
import { firebaseConfig, CURRENCY, AUTO_LOCK_MINUTES } from "./firebase-config.js";

const fb = initializeApp(firebaseConfig);
const auth = getAuth(fb);
const db = getFirestore(fb);
const NAMES = ["colleges", "sessions", "fees", "expenses", "loans", "cards"];
const PAGES = { dashboard: "Dashboard", colleges: "Colleges", hours: "Teaching Hours", payments: "Payments", expenses: "Expenses", loans: "Personal Loans", cards: "Credit Cards" };
const data = {};
let unsubs = [], page = "dashboard", editing = null, month = today().slice(0, 7), fCollege = "";

const $ = s => document.querySelector(s);
const col = n => collection(db, "owner", "data", n);
const ref = (n, id) => doc(db, "owner", "data", n, id);
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = v => Number(v) || 0;
const round = v => Math.round(v * 100) / 100;
const money = v => `<span class="money">${esc(CURRENCY)} ${num(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>`;
const sum = (list, f) => round(list.reduce((a, x) => a + num(f(x)), 0));
function today() { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
const dayName = d => new Date(d + "T00:00:00").toLocaleDateString("en-US", { weekday: "long" });
const college = id => data.colleges?.find(c => c.id === id);
const cname = id => college(id)?.name ?? "(deleted)";
const badge = p => `<span class="badge ${p ? "paid" : "pending"}">${p ? "PAID" : "PENDING"}</span>`;
function toast(t) { const el = $("#toast"); el.textContent = t; el.style.display = "block"; clearTimeout(el.t); el.t = setTimeout(() => el.style.display = "none", 3500); }
// Writes are not awaited by the screen, so report failures here.
const run = p => p.catch(e => toast("Not saved: " + e.message));

/* ---------- money calculations ---------- */
function monthsBetween(a, b) {
  const out = []; let [y, m] = a.split("-").map(Number);
  while (`${y}-${String(m).padStart(2, "0")}` <= b) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    if (++m > 12) { m = 1; y++; }
  }
  return out;
}
// Every amount a college owes: one per hourly class, one per month for monthly colleges.
function dues() {
  const hourly = data.sessions.filter(s => s.type === "hourly").map(s => ({
    key: "s:" + s.id, id: s.id, kind: "session", collegeId: s.collegeId, month: s.date.slice(0, 7),
    label: `${s.date} ${s.from}-${s.to} ${s.className}`, amount: s.amount, paid: !!s.paid, paidOn: s.paidOn
  }));
  const fees = [];
  const now = today().slice(0, 7);
  const listed = new Set();
  for (const c of data.colleges.filter(c => c.type === "monthly")) {
    const end = c.endMonth && c.endMonth < now ? c.endMonth : now;
    for (const m of monthsBetween(c.startMonth, end)) {
      const id = `${c.id}_${m}`, f = data.fees.find(x => x.id === id);
      listed.add(id);
      fees.push({ key: "f:" + id, id, kind: "fee", collegeId: c.id, month: m, label: "Monthly fee " + m,
        amount: f?.paid ? f.amount : c.rate, paid: !!f?.paid, paidOn: f?.paidOn });
    }
  }
  // Keep paid records visible even if the college was later edited.
  for (const f of data.fees.filter(f => f.paid && !listed.has(f.id)))
    fees.push({ key: "f:" + f.id, id: f.id, kind: "fee", collegeId: f.collegeId, month: f.month, label: "Monthly fee " + f.month, amount: f.amount, paid: true, paidOn: f.paidOn });
  return [...hourly, ...fees].sort((a, b) => b.month.localeCompare(a.month) || a.label.localeCompare(b.label));
}
function setPaid(d, paid) {
  const paidOn = paid ? today() : "";
  if (d.kind === "session") return updateDoc(ref("sessions", d.id), { paid, paidOn });
  return setDoc(ref("fees", d.id), { collegeId: d.collegeId, month: d.month, amount: d.amount, paid, paidOn });
}

/* ---------- reusable pieces ---------- */
const field = (label, name, type = "text", value = "", extra = "") =>
  `<label>${label}<input name="${name}" type="${type}" value="${esc(value)}" ${extra}></label>`;
const select = (label, name, options, value, extra = "") =>
  `<label>${label}<select name="${name}" ${extra}>${options.map(([v, t]) => `<option value="${esc(v)}" ${v === value ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>`;
const form = (title, body) => `<div class="panel"><h2>${editing ? "Edit" : "Add"} ${title}</h2><form id="form">${body}
  <button class="btn primary">${editing ? "Save changes" : "Add"}</button>${editing ? '<button type="button" class="btn" data-act="cancel">Cancel</button>' : ""}</form></div>`;
const table = (heads, rows) => `<div class="panel table-wrap">${rows.length
  ? `<table><thead><tr>${heads.map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table>`
  : '<p class="muted">Nothing here yet.</p>'}</div>`;
const actions = id => `<button class="btn small" data-act="edit" data-id="${id}">Edit</button> <button class="btn small danger" data-act="del" data-id="${id}">Delete</button>`;
const cards = list => `<div class="cards">${list.map(([t, v, cls = ""]) => `<div class="card"><span>${t}</span><b class="${cls}">${v}</b></div>`).join("")}</div>`;
const filters = withCollege => `<div class="filters">
  <label>Month (clear for all time)<input type="month" id="fMonth" value="${month}"></label>
  ${withCollege ? select("College", "fc", [["", "All colleges"], ...data.colleges.map(c => [c.id, c.name])], fCollege, 'id="fCollege"') : ""}</div>`;
const inMonth = d => !month || d.startsWith(month);

/* ---------- pages ---------- */
const views = {
  dashboard() {
    const d = dues().filter(x => inMonth(x.month));
    const received = sum(d.filter(x => x.paid), x => x.amount);
    const pending = sum(d.filter(x => !x.paid), x => x.amount);
    const spent = sum(data.expenses.filter(e => inMonth(e.date)), e => e.amount);
    const net = round(received - spent);
    const hrs = sum(data.sessions.filter(s => inMonth(s.date)), s => s.hours);
    return filters(false) + cards([["Received from colleges", money(received), "good"], ["Pending from colleges", money(pending)], ["Expenses", money(spent), "bad"],
      ["Net total (received - expenses)", money(net), net < 0 ? "bad" : "good"], ["Teaching hours", hrs]]) +
      table(["College", "Type", "Hours", "Received", "Pending"], data.colleges.map(c => {
        const x = d.filter(y => y.collegeId === c.id);
        return [esc(c.name), c.type, sum(data.sessions.filter(s => s.collegeId === c.id && inMonth(s.date)), s => s.hours),
          money(sum(x.filter(y => y.paid), y => y.amount)), money(sum(x.filter(y => !y.paid), y => y.amount))];
      }));
  },
  colleges() {
    const e = data.colleges.find(x => x.id === editing) || {};
    return form("college",
      field("College name", "name", "text", e.name, "required maxlength=100") +
      select("Payment type", "type", [["hourly", "Per hour"], ["monthly", "Monthly"]], e.type || "hourly") +
      field("Rate per hour, or monthly fee", "rate", "number", e.rate, "required min=0 step=0.01") +
      field("Start month (monthly only)", "startMonth", "month", e.startMonth || today().slice(0, 7), "required") +
      field("Last month (if you stopped)", "endMonth", "month", e.endMonth)) +
      table(["College", "Type", "Rate / fee", "From", "To", ""], data.colleges.map(c =>
        [esc(c.name), c.type, money(c.rate), esc(c.startMonth), esc(c.endMonth || "-"), actions(c.id)]));
  },
  hours() {
    if (!data.colleges.length) return '<div class="panel">Add a college first (menu &gt; Colleges).</div>';
    const e = data.sessions.find(x => x.id === editing) || {};
    const c = college(e.collegeId) || college(fCollege) || data.colleges[0];
    const list = data.sessions.filter(s => inMonth(s.date) && (!fCollege || s.collegeId === fCollege))
      .sort((a, b) => (b.date + b.from).localeCompare(a.date + a.from));
    return form("class",
      select("College", "collegeId", data.colleges.map(x => [x.id, x.name]), c.id, 'id="sCollege"') +
      field("Date", "date", "date", e.date || today(), "required") +
      field("Day", "day", "text", dayName(e.date || today()), "readonly tabindex=-1") +
      field("Time from", "from", "time", e.from, "required") +
      field("Time to", "to", "time", e.to, "required") +
      field("Class / subject", "className", "text", e.className, "required maxlength=100") +
      field("Grade", "grade", "text", e.grade, "required maxlength=30") +
      field("Per hour charge (hourly only)", "rate", "number", e.rate ?? (c.type === "hourly" ? c.rate : 0), "required min=0 step=0.01")) +
      filters(true) + cards([["Total hours", sum(list, s => s.hours)], ["Hourly class amount", money(sum(list, s => s.amount))]]) +
      table(["Date", "Day", "Time", "College", "Class", "Grade", "Hours", "Per hour", "Amount", "Status", ""], list.map(s => [
        esc(s.date), dayName(s.date), `${esc(s.from)} - ${esc(s.to)}`, esc(cname(s.collegeId)), esc(s.className), esc(s.grade), s.hours,
        s.type === "hourly" ? money(s.rate) : "-", s.type === "hourly" ? money(s.amount) : "Monthly fee",
        s.type === "hourly" ? badge(s.paid) : "-", actions(s.id)]));
  },
  payments() {
    const list = dues().filter(x => inMonth(x.month) && (!fCollege || x.collegeId === fCollege));
    const open = list.filter(x => !x.paid);
    return filters(true) + cards([["Paid", money(sum(list.filter(x => x.paid), x => x.amount)), "good"], ["Pending", money(sum(open, x => x.amount))]]) +
      (fCollege && open.length ? `<p><button class="btn primary" data-act="payall">Mark all ${open.length} shown as paid</button></p>` : "") +
      table(["College", "Details", "Amount", "Status", "Paid on", ""], list.map(x => [esc(cname(x.collegeId)), esc(x.label), money(x.amount), badge(x.paid), esc(x.paidOn || "-"),
        `<button class="btn small" data-act="pay" data-id="${esc(x.key)}">${x.paid ? "Undo (pending)" : "Mark as paid"}</button>`]));
  },
  expenses() {
    const e = data.expenses.find(x => x.id === editing) || {};
    const list = data.expenses.filter(x => inMonth(x.date)).sort((a, b) => b.date.localeCompare(a.date));
    return form("expense",
      field("Date", "date", "date", e.date || today(), "required") +
      field("Amount", "amount", "number", e.amount, "required min=0 step=0.01") +
      select("Category", "category", ["Transport", "Food", "Bills", "Rent", "Materials", "Health", "Family", "Other"].map(x => [x, x]), e.category || "Transport") +
      field("Why / reason", "reason", "text", e.reason, "required maxlength=200")) +
      filters(false) + cards([["Total expenses", money(sum(list, x => x.amount)), "bad"]]) +
      table(["Date", "Category", "Reason", "Amount", ""], list.map(x => [esc(x.date), esc(x.category), esc(x.reason), money(x.amount), actions(x.id)]));
  },
  loans() {
    const e = data.loans.find(x => x.id === editing) || {};
    return form("loan",
      field("Loan from / name", "name", "text", e.name, "required maxlength=100") +
      field("Total loan amount", "total", "number", e.total, "required min=0 step=0.01") +
      field("Already paid back", "repaid", "number", e.repaid ?? 0, "required min=0 step=0.01") +
      field("Note", "note", "text", e.note, "maxlength=200")) +
      cards([["Total loans", money(sum(data.loans, x => x.total))], ["Still to pay", money(sum(data.loans, x => x.total - x.repaid)), "bad"]]) +
      table(["Name", "Total", "Paid back", "Balance", "Note", ""], data.loans.map(x => [esc(x.name), money(x.total), money(x.repaid), money(x.total - x.repaid), esc(x.note), actions(x.id)]));
  },
  cards() {
    const e = data.cards.find(x => x.id === editing) || {};
    return form("credit card",
      field("Bank", "bank", "text", e.bank, "required maxlength=60") +
      field("Last 4 digits only", "last4", "text", e.last4, 'inputmode="numeric" pattern="[0-9]{4}" maxlength=4') +
      field("Card limit", "limit", "number", e.limit, "required min=0 step=0.01") +
      field("Amount due now", "due", "number", e.due, "required min=0 step=0.01") +
      field("Minimum payment", "minimum", "number", e.minimum ?? 0, "required min=0 step=0.01") +
      field("Due date", "dueDate", "date", e.dueDate, "required")) +
      cards([["Total due", money(sum(data.cards, x => x.due)), "bad"], ["Total limit", money(sum(data.cards, x => x.limit))]]) +
      table(["Bank", "Card", "Limit", "Due", "Minimum", "Available", "Due date", "Status", ""], data.cards.map(x => [esc(x.bank), x.last4 ? "**** " + esc(x.last4) : "-",
        money(x.limit), money(x.due), money(x.minimum), money(x.limit - x.due), esc(x.dueDate),
        x.due <= 0 ? badge(true) : x.dueDate < today() ? '<span class="bad"><b>OVERDUE</b></span>' : badge(false), actions(x.id)]));
  }
};
const STORE = { colleges: "colleges", hours: "sessions", expenses: "expenses", loans: "loans", cards: "cards" };

function render() {
  if (NAMES.some(n => !data[n])) return;
  // Keep what is being typed if the screen refreshes.
  const old = $("#form");
  const draft = old?.dataset.page === page + editing ? [...new FormData(old)] : null;
  $("#title").textContent = PAGES[page];
  $("#nav").innerHTML = Object.entries(PAGES).map(([k, v]) => `<button data-page="${k}" class="${k === page ? "active" : ""}">${v}</button>`).join("");
  $("#view").innerHTML = views[page]();
  const f = $("#form");
  if (f) { f.dataset.page = page + editing; draft?.forEach(([k, v]) => { if (f.elements[k]) f.elements[k].value = v; }); }
}

function save(values) {
  const name = STORE[page];
  const v = Object.fromEntries(Object.entries(values).map(([k, x]) => [k, x.trim()]));
  for (const k of ["rate", "amount", "total", "repaid", "limit", "due", "minimum"]) if (k in v) v[k] = num(v[k]);
  if (name === "sessions") {
    const mins = t => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
    const length = mins(v.to) - mins(v.from);
    if (length <= 0) return toast("'Time to' must be later than 'Time from'.");
    const old = data.sessions.find(x => x.id === editing);
    delete v.day;
    v.type = old && old.collegeId === v.collegeId ? old.type : college(v.collegeId).type;
    v.hours = round(length / 60);
    v.amount = v.type === "hourly" ? round(length / 60 * v.rate) : 0;
    v.paid = old?.paid ?? false;
    v.paidOn = old?.paidOn ?? "";
  }
  if (name === "colleges" && v.endMonth && v.endMonth < v.startMonth) return toast("Last month is before start month.");
  const id = editing;
  editing = null;
  $("#form").dataset.page = "";
  run(id ? setDoc(ref(name, id), v) : addDoc(col(name), v));
  toast("Saved");
}

/* ---------- events ---------- */
document.addEventListener("submit", e => { e.preventDefault(); save(Object.fromEntries(new FormData(e.target))); });
document.addEventListener("change", e => {
  const t = e.target;
  if (t.id === "fMonth") { month = t.value; render(); }
  if (t.id === "fCollege") { fCollege = t.value; render(); }
  if (t.id === "sCollege") { const c = college(t.value); t.form.elements.rate.value = c.type === "hourly" ? c.rate : 0; }
  if (t.name === "date" && t.form?.elements.day && t.value) t.form.elements.day.value = dayName(t.value);
});
document.addEventListener("click", e => {
  const b = e.target.closest("button");
  if (e.target.id === "shade") document.body.classList.remove("menu");
  if (!b) return;
  if (b.id === "menuBtn") document.body.classList.toggle("menu");
  if (b.id === "hideBtn") b.textContent = document.body.classList.toggle("hide-money") ? "Show amounts" : "Hide amounts";
  if (b.id === "signout") signOut(auth);
  if (b.id === "backupBtn") backup();
  if (b.dataset.page) { page = b.dataset.page; editing = null; fCollege = ""; document.body.classList.remove("menu"); render(); scrollTo(0, 0); }
  const { act, id } = b.dataset;
  if (act === "cancel") { editing = null; render(); }
  if (act === "edit") { editing = id; render(); scrollTo(0, 0); }
  if (act === "pay") { const d = dues().find(x => x.key === id); run(setPaid(d, !d.paid)); }
  if (act === "payall") {
    const list = dues().filter(x => !x.paid && inMonth(x.month) && x.collegeId === fCollege);
    if (confirm(`Mark ${list.length} payment(s) as paid?`)) list.forEach(d => run(setPaid(d, true)));
  }
  if (act === "del") remove(STORE[page], id);
});
function remove(name, id) {
  if (name === "colleges" && (data.sessions.some(s => s.collegeId === id) || data.fees.some(f => f.collegeId === id)))
    return toast("This college has records. Set its 'Last month' instead of deleting.");
  if (confirm("Delete this record? This cannot be undone.")) { if (editing === id) editing = null; run(deleteDoc(ref(name, id))); }
}
function backup() {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  a.download = `teacher-backup-${today()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ---------- login ---------- */
$("#signin").addEventListener("click", async () => {
  $("#loginMsg").textContent = "";
  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    // Persistence is set at start-up so the popup opens directly from the tap.
    await signInWithPopup(auth, provider);
  } catch (e) { $("#loginMsg").textContent = "Sign-in failed: " + (e.code || e.message); }
});
setPersistence(auth, browserSessionPersistence);

function stop() {
  unsubs.forEach(u => u()); unsubs = [];
  NAMES.forEach(n => delete data[n]);
  editing = null; page = "dashboard";
  $("#view").innerHTML = "";
  $("#app").hidden = true;
  $("#login").hidden = false;
  document.body.classList.remove("menu");
}
onAuthStateChanged(auth, async user => {
  stop();
  if (!user) return;
  try { await getDocs(col("colleges")); } // the database rules decide who the owner is
  catch (e) {
    $("#loginMsg").textContent = e.code === "permission-denied" ? "Access denied. This app belongs to another account." : "Cannot connect. Check your internet and try again.";
    return signOut(auth);
  }
  $("#loginMsg").textContent = "";
  $("#login").hidden = true;
  $("#app").hidden = false;
  unsubs = NAMES.map(n => onSnapshot(col(n), snap => { data[n] = snap.docs.map(d => ({ ...d.data(), id: d.id })); render(); },
    e => toast("Error: " + e.message)));
  resetIdle();
});

/* ---------- privacy protections ---------- */
let idle, last = Date.now();
function resetIdle() {
  last = Date.now();
  clearTimeout(idle);
  idle = setTimeout(() => auth.currentUser && signOut(auth), AUTO_LOCK_MINUTES * 60000);
}
["pointerdown", "keydown", "scroll"].forEach(n => addEventListener(n, () => { if (Date.now() - last < AUTO_LOCK_MINUTES * 60000) resetIdle(); }, { passive: true }));
const cover = on => document.body.classList.toggle("covered", on && !$("#app").hidden);
addEventListener("blur", () => cover(true));
addEventListener("focus", () => cover(false));
document.addEventListener("visibilitychange", () => {
  cover(document.hidden);
  // Phones pause timers in the background, so check the time on return.
  if (!document.hidden && auth.currentUser && Date.now() - last >= AUTO_LOCK_MINUTES * 60000) signOut(auth);
});
addEventListener("pointerdown", () => cover(false));
["gesturestart", "gesturechange", "dblclick", "contextmenu", "copy", "cut", "dragstart"].forEach(n =>
  document.addEventListener(n, e => { if (!e.target.closest?.("input,textarea")) e.preventDefault(); }, { passive: false }));
addEventListener("wheel", e => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
addEventListener("keydown", e => { if ((e.ctrlKey || e.metaKey) && ["+", "-", "=", "0", "p", "s"].includes(e.key.toLowerCase())) e.preventDefault(); });
document.addEventListener("touchmove", e => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
