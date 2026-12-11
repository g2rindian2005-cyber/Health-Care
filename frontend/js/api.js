/* ════════════════════════════════════════════════════════════════════
   HealthCare API layer — Supabase (PostgreSQL + Supabase Auth)

   This file exposes the SAME 8 API objects, method names, signatures
   and return shapes the pages were built against, so no page markup
   had to change for the migration:
     AuthAPI, PatientsAPI, BillingAPI, DiseasesAPI, DoctorsAPI,
     LabAPI, PharmacyAPI, MessagesAPI

   Data rules are enforced in the database by Row Level Security
   (see supabase/schema.sql): admin sees everything, a patient only
   their own rows (matched by email), a doctor only their own
   assignments and related records (matched by email).

   Connection values come from js/config.js:
     window.HMS_CONFIG = { SUPABASE_URL, SUPABASE_ANON_KEY }
   The anon key is safe in browser code because RLS protects data.
   Never put the service_role key or an SMTP password in this file.
   ════════════════════════════════════════════════════════════════════ */

const SUPABASE_URL = (window.HMS_CONFIG && window.HMS_CONFIG.SUPABASE_URL) || "";
const SUPABASE_ANON_KEY = (window.HMS_CONFIG && window.HMS_CONFIG.SUPABASE_ANON_KEY) || "";

function _supabaseConfigured() {
  return /^https:\/\//.test(SUPABASE_URL) &&
    SUPABASE_URL.indexOf("PASTE_YOUR") === -1 &&
    SUPABASE_ANON_KEY.length > 20 &&
    SUPABASE_ANON_KEY.indexOf("PASTE_YOUR") === -1;
}

/* Remember-me aware storage for the Supabase session: the session is
   kept in localStorage when "remember me" was ticked, otherwise in
   sessionStorage, matching the old hms_token behaviour. */
const _authStorage = {
  getItem(key) {
    try {
      return localStorage.getItem(key) || sessionStorage.getItem(key);
    } catch (e) { return null; }
  },
  setItem(key, value) {
    try {
      let remember = window.__hmsRemember;
      if (remember === undefined) {
        if (localStorage.getItem(key)) remember = true;
        else if (sessionStorage.getItem(key)) remember = false;
        else remember = !!localStorage.getItem("hms_token");
      }
      (remember ? localStorage : sessionStorage).setItem(key, value);
      (remember ? sessionStorage : localStorage).removeItem(key);
    } catch (e) {}
  },
  removeItem(key) {
    try {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
    } catch (e) {}
  }
};

let _supabaseClient = null;
function _sb() {
  if (!_supabaseConfigured()) return null;
  if (typeof window.supabase === "undefined" || !window.supabase.createClient) return null;
  if (!_supabaseClient) {
    _supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storage: _authStorage
      }
    });
  }
  return _supabaseClient;
}

/* ── Session token helpers (unchanged contract for every page) ──────
   hms_token holds the Supabase access token. Pages and ui.js use its
   presence as the signed-in guard; the Supabase client itself keeps
   the refreshable session. */
function getToken() {
  try {
    return localStorage.getItem("hms_token") || sessionStorage.getItem("hms_token") || "";
  } catch (e) { return ""; }
}
function setToken(t, remember = true) {
  const store = remember ? localStorage : sessionStorage;
  const other = remember ? sessionStorage : localStorage;
  try {
    other.removeItem("hms_token");
    other.removeItem("hms_user");
    other.removeItem("hms_role");
    store.setItem("hms_token", t);
  } catch (e) {}
}
function clearToken() {
  try {
    localStorage.removeItem("hms_token");
    sessionStorage.removeItem("hms_token");
  } catch (e) {}
}
function _clearIdentityCache() {
  try {
    sessionStorage.removeItem("hms_pid");
    sessionStorage.removeItem("hms_did");
    sessionStorage.removeItem("hms_doctor_name");
  } catch (e) {}
}

function _tokenPayloadFrom(token) {
  try {
    const parts = (token || "").split(".");
    if (parts.length !== 3) return {};
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = decodeURIComponent(
      atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4))
        .split("")
        .map((c) => "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2))
        .join("")
    );
    return JSON.parse(json);
  } catch (e) { return {}; }
}
function getMyEmail() {
  const fromToken = _tokenPayloadFrom(getToken()).email;
  if (fromToken) return String(fromToken).toLowerCase();
  try {
    return (localStorage.getItem("hms_email") ||
            sessionStorage.getItem("hms_email") || "").toLowerCase();
  } catch (e) { return ""; }
}
/* Role comes from the profiles table at login and is cached in
   hms_role. The login-page toggle never grants a role. Safe default
   is patient, never admin. */
function getMyRole() {
  try {
    const role = localStorage.getItem("hms_role") || sessionStorage.getItem("hms_role");
    if (role === "admin" || role === "doctor" || role === "patient") return role;
  } catch (e) {}
  return "patient";
}

/* ── Small helpers ───────────────────────────────────────────────── */

function _fail(message) {
  const err = new Error(message);
  err.isApiError = true;
  throw err;
}

function _friendlyDbError(error) {
  if (!error) return "Something went wrong. Please try again.";
  const msg = String(error.message || error);
  if (/row-level security/i.test(msg)) {
    return "You do not have permission to do that.";
  }
  if (/duplicate key|already exists/i.test(msg)) {
    if (/email/i.test(msg)) return "A record with this email already exists.";
    return "This record already exists.";
  }
  if (/violates foreign key/i.test(msg)) {
    return "A linked record was not found. Please refresh and try again.";
  }
  if (/Insufficient stock/i.test(msg)) return "Insufficient stock to dispense";
  if (/transaction_id/i.test(msg) && /check/i.test(msg)) {
    return "UPI payment needs a valid 12-digit Transaction ID.";
  }
  if (/Failed to fetch|NetworkError/i.test(msg)) {
    return "Unable to reach the server. Please check your connection and try again.";
  }
  return msg;
}

/* Run one API operation. Ordinary failures toast (unless quiet) and
   return null — exactly like the old request() wrapper, so pages keep
   their truthiness checks. */
async function _run(quiet, fn) {
  try {
    const sb = _sb();
    if (!sb) {
      _fail("Supabase is not configured yet. Paste your Project URL and anon key in frontend/js/config.js (see SUPABASE_SETUP.md).");
    }
    const { data: sessionData } = await sb.auth.getSession();
    if (!sessionData || !sessionData.session) {
      clearToken();
      _fail("Please sign in again");
    }
    const fresh = sessionData.session.access_token;
    if (fresh && fresh !== getToken()) {
      setToken(fresh, !!localStorage.getItem("hms_token"));
    }
    return await fn(sb);
  } catch (err) {
    const msg = err && err.isApiError ? err.message : _friendlyDbError(err);
    if (!quiet && typeof showToast === "function") {
      try { showToast(msg, "error"); } catch (e) {}
    }
    return null;
  }
}

async function _rows(sb, table, build) {
  let query = sb.from(table).select("*");
  if (build) query = build(query);
  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

async function _one(sb, table, column, value) {
  const { data, error } = await sb.from(table).select("*")
    .eq(column, value).maybeSingle();
  if (error) throw error;
  return data || null;
}

async function _insert(sb, table, row) {
  const { data, error } = await sb.from(table).insert(row).select("*").single();
  if (error) throw error;
  return data;
}

async function _update(sb, table, column, value, row, notFoundMessage) {
  const { data, error } = await sb.from(table).update(row)
    .eq(column, value).select("*");
  if (error) throw error;
  if (!data || !data.length) _fail(notFoundMessage);
  return data[0];
}

async function _remove(sb, table, column, value, notFoundMessage) {
  const { data, error } = await sb.from(table).delete()
    .eq(column, value).select(column);
  if (error) throw error;
  if (!data || !data.length) _fail(notFoundMessage);
  return data[0];
}

async function _exists(sb, table, column, value, message) {
  const row = await _one(sb, table, column, value);
  if (!row) _fail(message);
  return row;
}

/* ── Value normalisation ───────────────────────────────────────────
   Postgres returns numeric columns as strings and timestamps as ISO
   strings. Pages expect numbers and "YYYY-MM-DD HH:mm:ss" strings. */

const _NUMERIC_FIELDS = [
  "amount", "discount", "net_amount", "amount_paid", "due_amount",
  "consultation_fee", "price", "unit_price", "total_amount",
  "test_price", "total_due"
];
const _TIMESTAMP_FIELDS = [
  "registration_date", "appointment_date", "assignment_date",
  "patient_waiting_at", "bill_date", "payment_date", "order_date",
  "report_date", "report_sent_at", "prescribed_date", "dispensed_date",
  "created_at", "updated_at"
];

function _pad(n) { return String(n).padStart(2, "0"); }
function _formatTimestamp(value) {
  if (!value) return value || null;
  const d = new Date(value);
  if (isNaN(d.getTime())) return value;
  return d.getFullYear() + "-" + _pad(d.getMonth() + 1) + "-" + _pad(d.getDate()) +
    " " + _pad(d.getHours()) + ":" + _pad(d.getMinutes()) + ":" + _pad(d.getSeconds());
}

function _normalize(row) {
  if (!row || typeof row !== "object") return row;
  const out = Object.assign({}, row);
  _NUMERIC_FIELDS.forEach((f) => {
    if (out[f] !== null && out[f] !== undefined && out[f] !== "") {
      out[f] = Number(out[f]);
    }
  });
  _TIMESTAMP_FIELDS.forEach((f) => {
    if (out[f]) out[f] = _formatTimestamp(out[f]);
  });
  if (typeof out.is_active === "boolean") out.is_active = out.is_active ? 1 : 0;
  if (typeof out.requires_prescription === "boolean") {
    out.requires_prescription = out.requires_prescription ? 1 : 0;
  }
  return out;
}
function _normalizeAll(rows) { return (rows || []).map(_normalize); }

function _fullName(row) {
  if (!row) return "";
  return ((row.first_name || "") + " " + (row.last_name || "")).trim();
}

/* Convert a page-supplied date/time into a database timestamp.
   "YYYY-MM-DD HH:mm" is local hospital time, so it is converted with
   the browser's timezone instead of being read as UTC. */
function _toDbTimestamp(value) {
  if (value === null || value === undefined || value === "") return null;
  const s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(s + "T12:00:00");
    return isNaN(d.getTime()) ? s : d.toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(s)) {
    const d = new Date(s.replace(" ", "T"));
    return isNaN(d.getTime()) ? s : d.toISOString();
  }
  return s;
}

const _INT_FIELDS = [
  "patient_id", "doctor_id", "disease_id", "bill_id", "test_id",
  "medicine_id", "ordered_by", "diagnosed_by", "quantity",
  "duration_days", "stock_quantity", "reorder_level",
  "turnaround_hours", "experience_years"
];
const _MONEY_FIELDS = [
  "amount", "discount", "amount_paid", "consultation_fee", "price", "unit_price"
];
const _DATE_FIELDS = ["date_of_birth", "joining_date", "diagnosis_date", "follow_up_date", "expiry_date"];
const _DB_TIMESTAMP_FIELDS = [
  "appointment_date", "patient_waiting_at", "bill_date", "payment_date",
  "order_date", "report_date", "prescribed_date", "dispensed_date",
  "registration_date"
];

/* Pick only allowed fields from a page body, applying aliases and
   type conversion. Unknown fields are ignored, like the old API. */
function _pick(body, fields, aliases) {
  const src = body || {};
  const out = {};
  (fields || []).forEach((field) => {
    let value = src[field];
    if (value === undefined && aliases) {
      for (const alias of Object.keys(aliases)) {
        if (aliases[alias] === field && src[alias] !== undefined) {
          value = src[alias];
          break;
        }
      }
    }
    if (value === undefined) return;

    if (_INT_FIELDS.indexOf(field) !== -1) {
      value = (value === null || value === "") ? null : parseInt(value, 10);
      if (value !== null && isNaN(value)) value = null;
    } else if (_MONEY_FIELDS.indexOf(field) !== -1) {
      value = (value === null || value === "") ? null : Number(value);
      if (value !== null && isNaN(value)) value = null;
    } else if (_DATE_FIELDS.indexOf(field) !== -1) {
      value = value ? String(value).slice(0, 10) : null;
    } else if (_DB_TIMESTAMP_FIELDS.indexOf(field) !== -1) {
      value = _toDbTimestamp(value);
    } else if (field === "email") {
      value = value ? String(value).trim().toLowerCase() : null;
    } else if (field === "is_active" || field === "requires_prescription") {
      value = value === true || value === 1 || value === "1" || value === "true";
    }
    out[field] = value;
  });
  return out;
}

function _requireFields(body, fields) {
  for (const field of fields) {
    const value = body ? body[field] : undefined;
    if (value === undefined || value === null || value === "") {
      _fail("Missing field: " + field);
    }
  }
}

function _requireUpdate(row) {
  if (!row || !Object.keys(row).length) _fail("No fields to update");
}

/* Lookup maps for enriching rows with patient/doctor names. RLS
   limits these reads to rows the signed-in user may see; names for
   rows outside that scope simply come back empty. */
async function _nameMaps(sb) {
  const [patients, doctors] = await Promise.all([
    _rows(sb, "patients", (q) => q.select("patient_id, first_name, last_name")),
    _rows(sb, "doctors", (q) => q.select("doctor_id, first_name, last_name, specialization"))
  ]);
  const patientNames = {};
  patients.forEach((p) => { patientNames[p.patient_id] = _fullName(p); });
  const doctorInfo = {};
  doctors.forEach((d) => {
    doctorInfo[d.doctor_id] = { name: _fullName(d), specialization: d.specialization || "" };
  });
  return { patientNames, doctorInfo };
}

function _enrichAssignment(row, maps, diseasesById) {
  const out = _normalize(row);
  const doc = maps.doctorInfo[out.doctor_id] || {};
  out.doctor_name = doc.name || "";
  out.specialization = doc.specialization || "";
  out.patient_name = maps.patientNames[out.patient_id] || "";
  out.disease_name = out.disease_id && diseasesById
    ? (diseasesById[out.disease_id] || "")
    : "";
  return out;
}

async function _diseaseNames(sb) {
  const rows = await _rows(sb, "diseases", (q) => q.select("disease_id, disease_name"));
  const map = {};
  rows.forEach((d) => { map[d.disease_id] = d.disease_name; });
  return map;
}

/* ── Report email (optional Edge Function) ─────────────────────────
   Calls supabase/functions/send-report. The function verifies the
   caller, sends the email with SMTP secrets from its environment,
   and only then marks report_sent_at/report_sent_to. If it is not
   deployed, this returns a clear error and nothing is marked sent. */
async function _sendReportEmail(sb, payload) {
  const { data, error } = await sb.functions.invoke("send-report", { body: payload });
  if (error) {
    let detail = "";
    try {
      if (error.context && typeof error.context.json === "function") {
        const body = await error.context.json();
        detail = body && (body.error || body.message) || "";
      }
    } catch (e) {}
    if (detail) _fail(detail);
    _fail("Email service is not deployed yet. Deploy the send-report Edge Function and set its SMTP secrets (see SUPABASE_SETUP.md). Nothing was marked as sent.");
  }
  if (!data || data.error) {
    _fail((data && data.error) || "Could not send the report email. Nothing was marked as sent.");
  }
  return data;
}

/* Best-effort auto email after a report becomes ready. Never throws
   and never blocks the save; returns true only when email was sent. */
async function _autoSendReport(sb, payload) {
  try {
    await _sendReportEmail(sb, payload);
    return true;
  } catch (e) {
    return false;
  }
}

/* ── PATIENTS ────────────────────────────────────────────────────── */

const _PATIENT_FIELDS = [
  "first_name", "last_name", "date_of_birth", "gender", "phone",
  "email", "address", "city", "pincode", "blood_group",
  "emergency_contact", "emergency_phone", "insurance_number",
  "medical_notes"
];

const PatientsAPI = {
  list: () => _run(false, async (sb) => {
    const rows = await _rows(sb, "patients",
      (q) => q.order("patient_id", { ascending: false }));
    const patients = _normalizeAll(rows);
    return { count: patients.length, patients };
  }),

  get: (id) => _run(false, async (sb) => {
    const patient = await _one(sb, "patients", "patient_id", id);
    if (!patient) _fail("Patient not found");

    const [bills, payments, diseases, assignments, maps] = await Promise.all([
      _rows(sb, "bills", (q) => q.eq("patient_id", id)
        .order("bill_date", { ascending: false })),
      _rows(sb, "payments", (q) => q.eq("patient_id", id)),
      _rows(sb, "diseases", (q) => q.eq("patient_id", id)
        .order("diagnosis_date", { ascending: false })),
      _rows(sb, "assignments", (q) => q.eq("patient_id", id)
        .order("appointment_date", { ascending: false })),
      _nameMaps(sb)
    ]);

    const totalBilled = bills.reduce((sum, b) => sum + Number(b.net_amount || 0), 0);
    const totalPaid = payments.reduce((sum, p) => sum + Number(p.amount_paid || 0), 0);

    return {
      patient: _normalize(patient),
      synchronised: {
        total_due: Math.round((totalBilled - totalPaid) * 100) / 100,
        bills: _normalizeAll(bills),
        diseases: _normalizeAll(diseases),
        assignments: assignments.map((a) => _enrichAssignment(a, maps, null))
      }
    };
  }),

  byEmail: (email) => _run(false, async (sb) => {
    const target = String(email || "").trim().toLowerCase();
    if (!target) return { patient: null };
    const { data, error } = await sb.from("patients").select("*")
      .ilike("email", target).maybeSingle();
    if (error) throw error;
    return { patient: data ? _normalize(data) : null };
  }),

  create: (body) => _run(false, async (sb) => {
    _requireFields(body, ["first_name", "last_name", "date_of_birth", "gender", "phone"]);
    const row = _pick(body, _PATIENT_FIELDS);
    const created = await _insert(sb, "patients", row);
    return { message: "Patient created", patient_id: created.patient_id };
  }),

  update: (id, body) => _run(false, async (sb) => {
    const row = _pick(body, _PATIENT_FIELDS);
    _requireUpdate(row);
    await _update(sb, "patients", "patient_id", id, row, "Patient not found");
    return { message: "Patient updated", patient_id: Number(id) };
  }),

  remove: (id) => _run(false, async (sb) => {
    await _remove(sb, "patients", "patient_id", id, "Patient not found");
    return { message: "Patient deleted", patient_id: Number(id) };
  }),

  /* Email the complete patient history report. Marks nothing on
     failure; the Edge Function marks only after a successful send. */
  sendHistoryReport: (id) => _run(false, async (sb) => {
    const patient = await _one(sb, "patients", "patient_id", id);
    if (!patient) _fail("Patient not found");
    if (!patient.email) {
      _fail("The patient has no email address on file — add an email to the patient record first");
    }
    const result = await _sendReportEmail(sb, {
      type: "patient_history",
      patient_id: Number(id)
    });
    return {
      message: "Patient history report sent",
      patient_id: Number(id),
      email: result.email || patient.email,
      report_sent_at: result.report_sent_at
        ? _formatTimestamp(result.report_sent_at)
        : _formatTimestamp(new Date().toISOString())
    };
  })
};

/* ── BILLING ─────────────────────────────────────────────────────── */

const _BILL_FIELDS = [
  "patient_id", "description", "category", "amount", "discount",
  "status", "bill_date"
];
const _PAYMENT_FIELDS = [
  "bill_id", "patient_id", "amount_paid", "payment_method",
  "transaction_id", "remarks", "payment_date"
];

async function _enrichBills(sb, rows) {
  const maps = await _nameMaps(sb);
  return rows.map((row) => {
    const out = _normalize(row);
    out.patient_name = maps.patientNames[out.patient_id] || "";
    return out;
  });
}

const BillingAPI = {
  listBills: () => _run(false, async (sb) => {
    const rows = await _rows(sb, "bills",
      (q) => q.order("bill_date", { ascending: false }));
    const bills = await _enrichBills(sb, rows);
    return { count: bills.length, bills };
  }),

  getBill: (id) => _run(false, async (sb) => {
    const bill = await _one(sb, "bills", "bill_id", id);
    if (!bill) _fail("Bill not found");
    const payments = await _rows(sb, "payments", (q) => q.eq("bill_id", id)
      .order("payment_date", { ascending: false }));
    return { bill: _normalize(bill), payments: _normalizeAll(payments) };
  }),

  billsFor: (patientId) => _run(false, async (sb) => {
    const rows = await _rows(sb, "bills", (q) => q.eq("patient_id", patientId)
      .order("bill_date", { ascending: false }));
    const bills = _normalizeAll(rows);
    return { count: bills.length, bills };
  }),

  createBill: (body) => _run(false, async (sb) => {
    if (!body || !body.patient_id || !body.description ||
        body.amount === undefined || body.amount === null || body.amount === "") {
      _fail("patient_id, description and amount are required");
    }
    await _exists(sb, "patients", "patient_id", body.patient_id,
      "Patient not found — cannot create bill");
    const row = _pick(body, _BILL_FIELDS);
    if (row.discount === null || row.discount === undefined) row.discount = 0;
    if (!row.category) row.category = "Consultation";
    if (!row.status) row.status = "Pending";
    if (!row.bill_date) delete row.bill_date;
    const created = await _insert(sb, "bills", row);
    return { message: "Bill created", bill_id: created.bill_id };
  }),

  updateBill: (id, body) => _run(false, async (sb) => {
    const row = _pick(body, _BILL_FIELDS);
    _requireUpdate(row);
    await _update(sb, "bills", "bill_id", id, row, "Bill not found");
    return { message: "Bill updated", bill_id: Number(id) };
  }),

  removeBill: (id) => _run(false, async (sb) => {
    await _remove(sb, "bills", "bill_id", id, "Bill not found");
    return { message: "Bill deleted", bill_id: Number(id) };
  }),

  listPayments: () => _run(false, async (sb) => {
    const rows = await _rows(sb, "payments",
      (q) => q.order("payment_date", { ascending: false }));
    const maps = await _nameMaps(sb);
    const payments = rows.map((row) => {
      const out = _normalize(row);
      out.patient_name = maps.patientNames[out.patient_id] || "";
      return out;
    });
    return { count: payments.length, payments };
  }),

  paymentsFor: (patientId) => _run(false, async (sb) => {
    const [rows, bills] = await Promise.all([
      _rows(sb, "payments", (q) => q.eq("patient_id", patientId)
        .order("payment_date", { ascending: false })),
      _rows(sb, "bills", (q) => q.eq("patient_id", patientId)
        .select("bill_id, description, net_amount"))
    ]);
    const billMap = {};
    bills.forEach((b) => { billMap[b.bill_id] = b; });
    const payments = rows.map((row) => {
      const out = _normalize(row);
      const bill = billMap[out.bill_id] || {};
      out.bill_description = bill.description || "";
      out.net_amount = bill.net_amount !== undefined ? Number(bill.net_amount) : null;
      return out;
    });
    return { count: payments.length, payments };
  }),

  recordPayment: (body) => _run(false, async (sb) => {
    if (!body || !body.bill_id || !body.patient_id ||
        body.amount_paid === undefined || body.amount_paid === null ||
        body.amount_paid === "") {
      _fail("bill_id, patient_id and amount_paid are required");
    }
    const method = body.payment_method || "Cash";
    if (String(method).toUpperCase() === "UPI" &&
        !/^\d{12}$/.test(String(body.transaction_id || "").trim())) {
      _fail("UPI payment needs a valid 12-digit Transaction ID.");
    }
    await _exists(sb, "bills", "bill_id", body.bill_id, "Bill not found");
    const row = _pick(body, _PAYMENT_FIELDS);
    if (!row.payment_method) row.payment_method = "Cash";
    if (!row.payment_date) delete row.payment_date;
    const created = await _insert(sb, "payments", row);
    /* The database trigger refreshes the bill status to
       Paid / Partial / Pending after this insert. */
    return { message: "Payment recorded", payment_id: created.payment_id };
  }),

  dues: () => _run(false, async (sb) => {
    const [rows, payments] = await Promise.all([
      _rows(sb, "bills", (q) => q.in("status", ["Pending", "Partial"])
        .order("bill_date", { ascending: false })),
      _rows(sb, "payments", (q) => q.select("bill_id, amount_paid"))
    ]);
    const paidByBill = {};
    payments.forEach((p) => {
      paidByBill[p.bill_id] = (paidByBill[p.bill_id] || 0) + Number(p.amount_paid || 0);
    });
    const enriched = await _enrichBills(sb, rows);
    const dues = enriched.map((bill) => {
      bill.due_amount = Math.round(
        (Number(bill.net_amount || 0) - (paidByBill[bill.bill_id] || 0)) * 100
      ) / 100;
      return bill;
    });
    return { count: dues.length, dues };
  })
};

/* ── DISEASES ────────────────────────────────────────────────────── */

const _DISEASE_FIELDS = [
  "patient_id", "disease_name", "diagnosis_date", "severity",
  "symptoms", "description", "treatment", "prescribed_meds",
  "status", "diagnosed_by", "icd_code", "diagnosis_notes",
  "follow_up_date"
];
const _DISEASE_ALIASES = {
  treatment_details: "treatment",
  assigned_doctor_id: "diagnosed_by"
};

async function _enrichDiseases(sb, rows) {
  const maps = await _nameMaps(sb);
  return rows.map((row) => {
    const out = _normalize(row);
    out.patient_name = maps.patientNames[out.patient_id] || "";
    const doc = maps.doctorInfo[out.diagnosed_by] || {};
    out.doctor_name = doc.name || "";
    out.specialization = doc.specialization || "";
    return out;
  });
}

const DiseasesAPI = {
  list: () => _run(false, async (sb) => {
    const rows = await _rows(sb, "diseases",
      (q) => q.order("diagnosis_date", { ascending: false }));
    const diseases = await _enrichDiseases(sb, rows);
    return { count: diseases.length, diseases };
  }),

  get: (id) => _run(false, async (sb) => {
    const disease = await _one(sb, "diseases", "disease_id", id);
    if (!disease) _fail("Disease record not found");
    const enriched = await _enrichDiseases(sb, [disease]);
    return { disease: enriched[0] };
  }),

  create: (body) => _run(false, async (sb) => {
    if (!body || !body.patient_id || !body.disease_name || !body.diagnosis_date) {
      _fail("patient_id, disease_name and diagnosis_date are required");
    }
    await _exists(sb, "patients", "patient_id", body.patient_id,
      "Patient not found — cannot add disease");
    const row = _pick(body, _DISEASE_FIELDS, _DISEASE_ALIASES);
    if (row.diagnosed_by) {
      await _exists(sb, "doctors", "doctor_id", row.diagnosed_by, "Doctor not found");
    }
    if (!row.severity) row.severity = "Mild";
    if (!row.status) row.status = "Active";
    const created = await _insert(sb, "diseases", row);
    return { message: "Disease record created", disease_id: created.disease_id };
  }),

  update: (id, body) => _run(false, async (sb) => {
    const row = _pick(body, _DISEASE_FIELDS, _DISEASE_ALIASES);
    _requireUpdate(row);
    await _update(sb, "diseases", "disease_id", id, row, "Disease record not found");
    return { message: "Disease updated", disease_id: Number(id) };
  }),

  remove: (id) => _run(false, async (sb) => {
    await _remove(sb, "diseases", "disease_id", id, "Disease record not found");
    return { message: "Disease record deleted", disease_id: Number(id) };
  }),

  forPatient: (patientId) => _run(false, async (sb) => {
    const rows = await _rows(sb, "diseases", (q) => q.eq("patient_id", patientId)
      .order("diagnosis_date", { ascending: false }));
    const diseases = await _enrichDiseases(sb, rows);
    return { count: diseases.length, diseases };
  }),

  active: () => _run(false, async (sb) => {
    const rows = await _rows(sb, "diseases", (q) => q
      .in("status", ["Active", "Under Treatment"])
      .order("follow_up_date", { ascending: true, nullsFirst: false }));
    const activeDiseases = await _enrichDiseases(sb, rows);
    return { count: activeDiseases.length, active_diseases: activeDiseases };
  })
};

/* ── DOCTORS + ASSIGNMENTS (appointments) ────────────────────────── */

const _DOCTOR_FIELDS = [
  "first_name", "last_name", "specialization", "department", "phone",
  "email", "license_number", "availability", "available_hours",
  "consultation_fee", "gender", "date_of_birth", "qualification",
  "experience_years", "joining_date"
];
const _ASSIGNMENT_FIELDS = [
  "patient_id", "doctor_id", "disease_id", "appointment_date",
  "status", "room_number", "notes", "patient_waiting_at"
];

async function _assignmentList(sb, build) {
  const [rows, maps, diseaseNames] = await Promise.all([
    _rows(sb, "assignments", build),
    _nameMaps(sb),
    _diseaseNames(sb)
  ]);
  const assignments = rows.map((a) => _enrichAssignment(a, maps, diseaseNames));
  return { count: assignments.length, assignments };
}

const DoctorsAPI = {
  list: () => _run(false, async (sb) => {
    const rows = await _rows(sb, "doctors",
      (q) => q.order("doctor_id", { ascending: false }));
    const doctors = _normalizeAll(rows);
    return { count: doctors.length, doctors };
  }),

  get: (id) => _run(false, async (sb) => {
    const doctor = await _one(sb, "doctors", "doctor_id", id);
    if (!doctor) _fail("Doctor not found");
    const [rows, maps, diseaseNames] = await Promise.all([
      _rows(sb, "assignments", (q) => q.eq("doctor_id", id)
        .order("appointment_date", { ascending: false })),
      _nameMaps(sb),
      _diseaseNames(sb)
    ]);
    return {
      doctor: _normalize(doctor),
      assigned_patients: rows.map((a) => _enrichAssignment(a, maps, diseaseNames))
    };
  }),

  byEmail: (email) => _run(false, async (sb) => {
    const target = String(email || "").trim().toLowerCase();
    if (!target) return { doctor: null };
    const { data, error } = await sb.from("doctors").select("*")
      .ilike("email", target).maybeSingle();
    if (error) throw error;
    return { doctor: data ? _normalize(data) : null };
  }),

  create: (body) => _run(false, async (sb) => {
    if (!body || !body.first_name || !body.last_name || !body.specialization) {
      _fail("first_name, last_name and specialization are required");
    }
    const row = _pick(body, _DOCTOR_FIELDS);
    if (!row.availability) row.availability = "Available";
    if (!row.available_hours) row.available_hours = [];
    if (row.consultation_fee === null || row.consultation_fee === undefined) {
      row.consultation_fee = 0;
    }
    const created = await _insert(sb, "doctors", row);
    return { message: "Doctor added", doctor_id: created.doctor_id };
  }),

  update: (id, body) => _run(false, async (sb) => {
    const row = _pick(body, _DOCTOR_FIELDS);
    _requireUpdate(row);
    await _update(sb, "doctors", "doctor_id", id, row, "Doctor not found");
    return { message: "Doctor updated", doctor_id: Number(id) };
  }),

  remove: (id) => _run(false, async (sb) => {
    await _remove(sb, "doctors", "doctor_id", id, "Doctor not found");
    return { message: "Doctor deleted", doctor_id: Number(id) };
  }),

  listAssignments: () => _run(false, async (sb) =>
    _assignmentList(sb, (q) => q.order("appointment_date", { ascending: false }))),

  assignment: (id) => _run(false, async (sb) => {
    const row = await _one(sb, "assignments", "assignment_id", id);
    if (!row) _fail("Assignment not found");
    const [maps, diseaseNames] = await Promise.all([_nameMaps(sb), _diseaseNames(sb)]);
    return { assignment: _enrichAssignment(row, maps, diseaseNames) };
  }),

  forDoctor: (doctorId) => _run(false, async (sb) =>
    _assignmentList(sb, (q) => q.eq("doctor_id", doctorId)
      .order("appointment_date", { ascending: false }))),

  forPatient: (patientId) => _run(false, async (sb) =>
    _assignmentList(sb, (q) => q.eq("patient_id", patientId)
      .order("appointment_date", { ascending: false }))),

  assign: (body) => _run(false, async (sb) => {
    if (!body || !body.patient_id || !body.doctor_id) {
      _fail("patient_id and doctor_id are required");
    }
    if (!body.appointment_date) _fail("appointment_date is required");
    await _exists(sb, "patients", "patient_id", body.patient_id, "Patient not found");
    await _exists(sb, "doctors", "doctor_id", body.doctor_id, "Doctor not found");
    const row = _pick(body, _ASSIGNMENT_FIELDS);
    if (!row.status) row.status = "Assigned";
    const created = await _insert(sb, "assignments", row);
    return { message: "Doctor assigned", assignment_id: created.assignment_id };
  }),

  updateAssign: (id, body) => _run(false, async (sb) => {
    const row = _pick(body, _ASSIGNMENT_FIELDS);
    _requireUpdate(row);
    await _update(sb, "assignments", "assignment_id", id, row, "Assignment not found");
    return { message: "Assignment updated", assignment_id: Number(id) };
  }),

  /* Patient-waiting flag (video call). Quiet: a failed best-effort
     save must never toast. The database trigger lets a doctor change
     only this field on their own appointment. */
  setWaiting: (id, timestampOrNull) => _run(true, async (sb) => {
    await _update(sb, "assignments", "assignment_id", id,
      { patient_waiting_at: _toDbTimestamp(timestampOrNull) },
      "Assignment not found");
    return { message: "Assignment updated", assignment_id: Number(id) };
  }),

  removeAssign: (id) => _run(false, async (sb) => {
    await _remove(sb, "assignments", "assignment_id", id, "Assignment not found");
    return { message: "Assignment deleted", assignment_id: Number(id) };
  })
};

/* ── LABORATORY ──────────────────────────────────────────────────── */

const _LAB_TEST_FIELDS = [
  "test_name", "category", "sample_type", "unit", "normal_range",
  "price", "turnaround_hours", "is_active"
];
const _LAB_ORDER_FIELDS = [
  "patient_id", "test_id", "ordered_by", "priority", "status",
  "result_value", "remarks", "order_date", "report_date"
];

async function _enrichLabOrders(sb, rows) {
  const [maps, tests] = await Promise.all([
    _nameMaps(sb),
    _rows(sb, "lab_tests", (q) => q.select(
      "test_id, test_name, category, price, unit, normal_range"))
  ]);
  const testMap = {};
  tests.forEach((t) => { testMap[t.test_id] = t; });
  return rows.map((row) => {
    const out = _normalize(row);
    const test = testMap[out.test_id] || {};
    out.test_name = test.test_name || "";
    out.test_category = test.category || "";
    out.test_price = test.price !== undefined ? Number(test.price) : null;
    out.test_unit = test.unit || "";
    out.normal_range = test.normal_range || "";
    out.patient_name = maps.patientNames[out.patient_id] || "";
    const doc = maps.doctorInfo[out.ordered_by] || {};
    out.doctor_name = doc.name || "";
    return out;
  });
}

const LabAPI = {
  listTests: () => _run(false, async (sb) => {
    const rows = await _rows(sb, "lab_tests", (q) => q
      .order("category", { ascending: true })
      .order("test_name", { ascending: true }));
    const tests = _normalizeAll(rows);
    return { count: tests.length, tests };
  }),

  getTest: (id) => _run(false, async (sb) => {
    const test = await _one(sb, "lab_tests", "test_id", id);
    if (!test) _fail("Lab test not found");
    return { test: _normalize(test) };
  }),

  createTest: (body) => _run(false, async (sb) => {
    if (!body || !body.test_name) _fail("test_name is required");
    const row = _pick(body, _LAB_TEST_FIELDS);
    if (!row.category) row.category = "Biochemistry";
    if (row.price === null || row.price === undefined) row.price = 0;
    if (!row.turnaround_hours) row.turnaround_hours = 24;
    if (row.is_active === undefined) row.is_active = true;
    const created = await _insert(sb, "lab_tests", row);
    return { message: "Lab test created", test_id: created.test_id };
  }),

  updateTest: (id, body) => _run(false, async (sb) => {
    const row = _pick(body, _LAB_TEST_FIELDS);
    _requireUpdate(row);
    await _update(sb, "lab_tests", "test_id", id, row, "Lab test not found");
    return { message: "Lab test updated", test_id: Number(id) };
  }),

  removeTest: (id) => _run(false, async (sb) => {
    await _remove(sb, "lab_tests", "test_id", id, "Lab test not found");
    return { message: "Lab test deleted", test_id: Number(id) };
  }),

  listOrders: () => _run(false, async (sb) => {
    const rows = await _rows(sb, "lab_orders",
      (q) => q.order("order_date", { ascending: false }));
    const orders = await _enrichLabOrders(sb, rows);
    return { count: orders.length, orders };
  }),

  getOrder: (id) => _run(false, async (sb) => {
    const order = await _one(sb, "lab_orders", "order_id", id);
    if (!order) _fail("Lab order not found");
    const enriched = await _enrichLabOrders(sb, [order]);
    return { order: enriched[0] };
  }),

  createOrder: (body) => _run(false, async (sb) => {
    if (!body || !body.patient_id || !body.test_id) {
      _fail("patient_id and test_id are required");
    }
    await _exists(sb, "patients", "patient_id", body.patient_id,
      "Patient not found — cannot order a lab test");
    await _exists(sb, "lab_tests", "test_id", body.test_id, "Lab test not found");
    const row = _pick(body, _LAB_ORDER_FIELDS);
    if (row.ordered_by) {
      await _exists(sb, "doctors", "doctor_id", row.ordered_by, "Doctor not found");
    }
    if (!row.priority) row.priority = "Routine";
    if (!row.status) row.status = "Ordered";
    if (!row.order_date) delete row.order_date;
    if (!row.report_date) delete row.report_date;
    const created = await _insert(sb, "lab_orders", row);

    let reportEmailed = false;
    if (created.status === "Completed") {
      reportEmailed = await _autoSendReport(sb, {
        type: "lab_report",
        order_id: created.order_id
      });
    }
    return {
      message: "Lab test ordered",
      order_id: created.order_id,
      report_emailed: reportEmailed
    };
  }),

  updateOrder: (id, body) => _run(false, async (sb) => {
    const before = await _one(sb, "lab_orders", "order_id", id);
    if (!before) _fail("Lab order not found");
    const row = _pick(body, [
      "status", "result_value", "remarks", "report_date", "priority"
    ]);
    _requireUpdate(row);
    if (row.status === "Completed" && !row.report_date && !before.report_date) {
      row.report_date = new Date().toISOString();
    }
    const updated = await _update(sb, "lab_orders", "order_id", id, row,
      "Lab order not found");

    /* Auto-email exactly once: only on the transition into Completed. */
    let reportEmailed = false;
    if (before.status !== "Completed" && updated.status === "Completed") {
      reportEmailed = await _autoSendReport(sb, {
        type: "lab_report",
        order_id: Number(id)
      });
    }
    return {
      message: "Lab order updated",
      order_id: Number(id),
      report_emailed: reportEmailed
    };
  }),

  removeOrder: (id) => _run(false, async (sb) => {
    await _remove(sb, "lab_orders", "order_id", id, "Lab order not found");
    return { message: "Lab order deleted", order_id: Number(id) };
  }),

  ordersForPatient: (patientId) => _run(false, async (sb) => {
    const rows = await _rows(sb, "lab_orders", (q) => q.eq("patient_id", patientId)
      .order("order_date", { ascending: false }));
    const orders = await _enrichLabOrders(sb, rows);
    return { count: orders.length, orders };
  }),

  sendReport: (id) => _run(false, async (sb) => {
    const order = await _one(sb, "lab_orders", "order_id", id);
    if (!order) _fail("Lab order not found");
    const patient = await _one(sb, "patients", "patient_id", order.patient_id);
    if (!patient || !patient.email) {
      _fail("The patient has no email address on file — add an email to the patient record first");
    }
    const result = await _sendReportEmail(sb, {
      type: "lab_report",
      order_id: Number(id)
    });
    return {
      message: "Lab report sent",
      order_id: Number(id),
      email: result.email || patient.email,
      report_sent_at: result.report_sent_at
        ? _formatTimestamp(result.report_sent_at)
        : _formatTimestamp(new Date().toISOString())
    };
  }),

  pending: () => _run(false, async (sb) => {
    const rows = await _rows(sb, "lab_orders", (q) => q
      .in("status", ["Ordered", "Sample Collected", "Processing"])
      .order("order_date", { ascending: true }));
    const orders = await _enrichLabOrders(sb, rows);
    return { count: orders.length, orders };
  })
};

/* ── PHARMACY ────────────────────────────────────────────────────── */

const _MEDICINE_FIELDS = [
  "medicine_name", "generic_name", "category", "manufacturer", "unit",
  "unit_price", "stock_quantity", "reorder_level", "expiry_date",
  "requires_prescription"
];
const _PRESCRIPTION_FIELDS = [
  "patient_id", "doctor_id", "medicine_id", "quantity", "dosage",
  "frequency", "duration_days", "status", "remarks",
  "prescribed_date", "dispensed_date"
];

async function _enrichPrescriptions(sb, rows) {
  const [maps, medicines] = await Promise.all([
    _nameMaps(sb),
    _rows(sb, "medicines", (q) => q.select(
      "medicine_id, medicine_name, unit, unit_price, stock_quantity"))
  ]);
  const medicineMap = {};
  medicines.forEach((m) => { medicineMap[m.medicine_id] = m; });
  return rows.map((row) => {
    const out = _normalize(row);
    const med = medicineMap[out.medicine_id] || {};
    out.medicine_name = med.medicine_name || "";
    out.medicine_unit = med.unit || "";
    out.unit_price = med.unit_price !== undefined ? Number(med.unit_price) : null;
    out.total_amount = out.unit_price === null
      ? null
      : Math.round(out.unit_price * Number(out.quantity || 0) * 100) / 100;
    out.stock_quantity = med.stock_quantity !== undefined ? med.stock_quantity : null;
    out.patient_name = maps.patientNames[out.patient_id] || "";
    const doc = maps.doctorInfo[out.doctor_id] || {};
    out.doctor_name = doc.name || "";
    return out;
  });
}

const PharmacyAPI = {
  listMedicines: () => _run(false, async (sb) => {
    const rows = await _rows(sb, "medicines", (q) => q
      .order("category", { ascending: true })
      .order("medicine_name", { ascending: true }));
    const medicines = _normalizeAll(rows);
    return { count: medicines.length, medicines };
  }),

  getMedicine: (id) => _run(false, async (sb) => {
    const medicine = await _one(sb, "medicines", "medicine_id", id);
    if (!medicine) _fail("Medicine not found");
    return { medicine: _normalize(medicine) };
  }),

  createMedicine: (body) => _run(false, async (sb) => {
    if (!body || !body.medicine_name) _fail("medicine_name is required");
    const row = _pick(body, _MEDICINE_FIELDS);
    if (!row.category) row.category = "Other";
    if (!row.unit) row.unit = "Tablet";
    if (row.unit_price === null || row.unit_price === undefined) row.unit_price = 0;
    if (row.stock_quantity === null || row.stock_quantity === undefined) row.stock_quantity = 0;
    if (row.reorder_level === null || row.reorder_level === undefined) row.reorder_level = 20;
    if (row.requires_prescription === undefined) row.requires_prescription = true;
    const created = await _insert(sb, "medicines", row);
    return { message: "Medicine created", medicine_id: created.medicine_id };
  }),

  updateMedicine: (id, body) => _run(false, async (sb) => {
    const row = _pick(body, _MEDICINE_FIELDS);
    _requireUpdate(row);
    await _update(sb, "medicines", "medicine_id", id, row, "Medicine not found");
    return { message: "Medicine updated", medicine_id: Number(id) };
  }),

  removeMedicine: (id) => _run(false, async (sb) => {
    await _remove(sb, "medicines", "medicine_id", id, "Medicine not found");
    return { message: "Medicine deleted", medicine_id: Number(id) };
  }),

  listPrescriptions: () => _run(false, async (sb) => {
    const rows = await _rows(sb, "prescriptions",
      (q) => q.order("prescribed_date", { ascending: false }));
    const prescriptions = await _enrichPrescriptions(sb, rows);
    return { count: prescriptions.length, prescriptions };
  }),

  getPrescription: (id) => _run(false, async (sb) => {
    const prescription = await _one(sb, "prescriptions", "prescription_id", id);
    if (!prescription) _fail("Prescription not found");
    const enriched = await _enrichPrescriptions(sb, [prescription]);
    return { prescription: enriched[0] };
  }),

  createPrescription: (body) => _run(false, async (sb) => {
    if (!body || !body.patient_id || !body.medicine_id) {
      _fail("patient_id and medicine_id are required");
    }
    const quantity = body.quantity === undefined ? 1 : parseInt(body.quantity, 10);
    if (isNaN(quantity) || quantity < 1) _fail("quantity must be at least 1");

    await _exists(sb, "patients", "patient_id", body.patient_id,
      "Patient not found — cannot prescribe");
    const medicine = await _exists(sb, "medicines", "medicine_id", body.medicine_id,
      "Medicine not found");
    if (Number(medicine.stock_quantity) < quantity) {
      _fail("Insufficient stock — only " + medicine.stock_quantity + " left");
    }

    const row = _pick(body, _PRESCRIPTION_FIELDS);
    if (row.doctor_id) {
      await _exists(sb, "doctors", "doctor_id", row.doctor_id, "Doctor not found");
    }
    row.quantity = quantity;
    if (!row.status) row.status = "Pending";
    if (!row.prescribed_date) delete row.prescribed_date;
    if (!row.dispensed_date) delete row.dispensed_date;
    /* If created already Dispensed, the database trigger decrements
       stock atomically and rejects when stock is insufficient. */
    const created = await _insert(sb, "prescriptions", row);

    let reportEmailed = false;
    if (created.status === "Dispensed") {
      reportEmailed = await _autoSendReport(sb, {
        type: "prescription",
        prescription_id: created.prescription_id
      });
    }
    return {
      message: "Prescription created",
      prescription_id: created.prescription_id,
      report_emailed: reportEmailed
    };
  }),

  updatePrescription: (id, body) => _run(false, async (sb) => {
    const before = await _one(sb, "prescriptions", "prescription_id", id);
    if (!before) _fail("Prescription not found");
    const row = _pick(body, [
      "quantity", "dosage", "frequency", "duration_days", "status",
      "dispensed_date", "remarks"
    ]);
    _requireUpdate(row);
    if (row.quantity !== undefined &&
        (row.quantity === null || row.quantity < 1)) {
      _fail("quantity must be at least 1");
    }
    /* Transition into Dispensed decrements stock once in the
       database trigger; insufficient stock rejects the whole update. */
    const updated = await _update(sb, "prescriptions", "prescription_id", id, row,
      "Prescription not found");

    let reportEmailed = false;
    if (before.status !== "Dispensed" && updated.status === "Dispensed") {
      reportEmailed = await _autoSendReport(sb, {
        type: "prescription",
        prescription_id: Number(id)
      });
    }
    return {
      message: "Prescription updated",
      prescription_id: Number(id),
      report_emailed: reportEmailed
    };
  }),

  removePrescription: (id) => _run(false, async (sb) => {
    await _remove(sb, "prescriptions", "prescription_id", id, "Prescription not found");
    return { message: "Prescription deleted", prescription_id: Number(id) };
  }),

  prescriptionsForPatient: (patientId) => _run(false, async (sb) => {
    const rows = await _rows(sb, "prescriptions", (q) => q.eq("patient_id", patientId)
      .order("prescribed_date", { ascending: false }));
    const prescriptions = await _enrichPrescriptions(sb, rows);
    return { count: prescriptions.length, prescriptions };
  }),

  sendPrescription: (id) => _run(false, async (sb) => {
    const prescription = await _one(sb, "prescriptions", "prescription_id", id);
    if (!prescription) _fail("Prescription not found");
    const patient = await _one(sb, "patients", "patient_id", prescription.patient_id);
    if (!patient || !patient.email) {
      _fail("The patient has no email address on file — add an email to the patient record first");
    }
    const result = await _sendReportEmail(sb, {
      type: "prescription",
      prescription_id: Number(id)
    });
    return {
      message: "Prescription sent",
      prescription_id: Number(id),
      email: result.email || patient.email,
      report_sent_at: result.report_sent_at
        ? _formatTimestamp(result.report_sent_at)
        : _formatTimestamp(new Date().toISOString())
    };
  }),

  lowStock: () => _run(false, async (sb) => {
    const rows = await _rows(sb, "medicines",
      (q) => q.order("stock_quantity", { ascending: true }));
    const medicines = _normalizeAll(rows.filter(
      (m) => Number(m.stock_quantity) <= Number(m.reorder_level)
    ));
    return { count: medicines.length, medicines };
  })
};

/* ── MESSAGES (patient <-> doctor chat) ──────────────────────────── */

async function _messageList(sb, build) {
  const rows = await _rows(sb, "messages", (q) => build(q)
    .order("created_at", { ascending: true })
    .order("message_id", { ascending: true }));
  const messages = _normalizeAll(rows);
  return { count: messages.length, messages };
}

const MessagesAPI = {
  send: (body) => _run(false, async (sb) => {
    if (!body || !body.patient_id || !body.doctor_id) {
      _fail("patient_id and doctor_id are required");
    }
    if (body.sender !== "patient" && body.sender !== "doctor") {
      _fail("sender must be patient or doctor");
    }
    if (!body.text || !String(body.text).trim()) _fail("Message text is required");
    await _exists(sb, "patients", "patient_id", body.patient_id, "Patient not found");
    await _exists(sb, "doctors", "doctor_id", body.doctor_id, "Doctor not found");
    const created = await _insert(sb, "messages", {
      patient_id: parseInt(body.patient_id, 10),
      doctor_id: parseInt(body.doctor_id, 10),
      sender: body.sender,
      text: String(body.text).trim()
    });
    return { message: "Message sent", message_id: created.message_id };
  }),

  conversation: (patientId, doctorId, quiet) => _run(!!quiet, async (sb) =>
    _messageList(sb, (q) => q.eq("patient_id", patientId).eq("doctor_id", doctorId))),

  forDoctor: (doctorId, quiet) => _run(!!quiet, async (sb) =>
    _messageList(sb, (q) => q.eq("doctor_id", doctorId))),

  forPatient: (patientId, quiet) => _run(!!quiet, async (sb) =>
    _messageList(sb, (q) => q.eq("patient_id", patientId))),

  markRead: (patientId, doctorId) => _run(false, async (sb) => {
    const role = getMyRole();
    const patch = {};
    if (role === "patient" || role === "admin") patch.read_by_patient = true;
    if (role === "doctor" || role === "admin") patch.read_by_doctor = true;

    let query = sb.from("messages").update(patch)
      .eq("patient_id", patientId)
      .eq("doctor_id", doctorId);
    if (role === "patient") query = query.eq("sender", "doctor").eq("read_by_patient", false);
    if (role === "doctor") query = query.eq("sender", "patient").eq("read_by_doctor", false);

    const { data, error } = await query.select("message_id");
    if (error) throw error;
    return { message: "Messages marked as read", marked: (data || []).length };
  })
};

/* ── AUTH (Supabase Auth email/password) ───────────────────────────
   Role is read from public.profiles after sign-in. The signup
   trigger creates that row: doctor when the email matches an
   existing doctors record, patient otherwise. Admin is promoted in
   SQL only (see SUPABASE_SETUP.md) — never from the browser.

   Error codes intentionally match the old page handlers
   (UserNotConfirmedException, NotAuthorizedException, ...) so the
   login/register pages needed no changes. */

function _authError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function _mapAuthError(error, context) {
  const msg = String((error && error.message) || error || "");
  const code = String((error && error.code) || "");

  if (/already registered|already exists|user_already_exists/i.test(msg + code)) {
    return _authError("UsernameExistsException",
      "An account with this email already exists. Please sign in.");
  }
  if (/password.*(at least|too short|weak|characters)|weak_password/i.test(msg + code)) {
    return _authError("InvalidPasswordException",
      "Password is too weak. Use at least 6 characters.");
  }
  if (/invalid email|email.*invalid|validation_failed/i.test(msg + code)) {
    return _authError("InvalidParameterException",
      "Please enter a valid email address.");
  }
  if (/email not confirmed|not confirmed|email_not_confirmed/i.test(msg + code)) {
    return _authError("UserNotConfirmedException",
      "Your email is not confirmed yet. Enter the 6-digit code we sent you.");
  }
  if (/invalid login credentials|invalid credentials/i.test(msg)) {
    return _authError(context === "login" ? "NotAuthorizedException" : "CodeMismatchException",
      context === "login"
        ? "Invalid username or password."
        : "Invalid or expired code.");
  }
  if (/otp.*expired|token.*expired|expired/i.test(msg + code)) {
    return _authError("ExpiredCodeException",
      "This code has expired. Please request a new code.");
  }
  if (/otp|token|code/i.test(msg + code) && context !== "login") {
    return _authError("CodeMismatchException", "Invalid or expired code.");
  }
  if (/rate limit|too many|over_.*rate_limit/i.test(msg + code)) {
    return _authError("TooManyRequestsException",
      "Too many attempts. Please wait a few minutes and try again.");
  }
  if (/user not found/i.test(msg)) {
    return _authError("UserNotFoundException", "No account found for this email.");
  }
  return _authError(code || "AuthError", msg || "Authentication failed. Please try again.");
}

function _requireAuthClient(action) {
  const sb = _sb();
  if (!sb) {
    throw _authError("NotConfiguredException",
      action + " is not configured yet. Paste your Supabase URL and anon key in frontend/js/config.js.");
  }
  return sb;
}

async function _loadProfile(sb, user) {
  const { data, error } = await sb.from("profiles")
    .select("id, email, full_name, role")
    .eq("id", user.id)
    .maybeSingle();
  if (error) throw error;
  if (data) return data;

  /* Fallback for an account created before schema.sql was run:
     create the profile now. RLS allows patient, or doctor only when
     a doctors record matches this email. Never admin. */
  let role = "patient";
  const { data: doctor } = await sb.from("doctors")
    .select("doctor_id")
    .ilike("email", String(user.email || "").toLowerCase())
    .maybeSingle();
  if (doctor) role = "doctor";

  const profile = {
    id: user.id,
    email: String(user.email || "").toLowerCase(),
    full_name: (user.user_metadata &&
      (user.user_metadata.full_name || user.user_metadata.name)) || null,
    role
  };
  const { data: created, error: insertError } = await sb.from("profiles")
    .insert(profile).select("id, email, full_name, role").single();
  if (insertError) throw insertError;
  return created;
}

const AuthAPI = {
  /* Sign up. Resolves { userConfirmed, user }. When email
     confirmation is enabled in Supabase and the project email
     template sends a 6-digit code, the register page shows its code
     step; confirmSignUp verifies that code. */
  register: async (name, email, password) => {
    const sb = _requireAuthClient("Sign-up");
    const cleanEmail = String(email || "").trim().toLowerCase();
    const { data, error } = await sb.auth.signUp({
      email: cleanEmail,
      password,
      options: { data: { full_name: name, name } }
    });
    if (error) throw _mapAuthError(error, "register");

    /* Supabase returns an obfuscated user with no identities when the
       email is already registered (to avoid account enumeration). */
    if (data && data.user && Array.isArray(data.user.identities) &&
        data.user.identities.length === 0) {
      throw _authError("UsernameExistsException",
        "An account with this email already exists. Please sign in.");
    }

    const confirmed = !!(data && data.session);
    if (data && data.session) {
      /* Confirmation disabled: do not leave the new patient signed
         in on the register page; the page sends them to login. */
      try { await sb.auth.signOut(); } catch (e) {}
      clearToken();
    }
    return {
      userConfirmed: confirmed,
      user: { name, email: cleanEmail, role: "patient" }
    };
  },

  confirmSignUp: async (email, code) => {
    const sb = _requireAuthClient("Sign-in");
    const { error } = await sb.auth.verifyOtp({
      email: String(email || "").trim().toLowerCase(),
      token: String(code || "").trim(),
      type: "signup"
    });
    if (error) throw _mapAuthError(error, "confirm");
    /* Verification creates a session; the page flow goes to login,
       so sign back out and let the user sign in normally. */
    try { await sb.auth.signOut(); } catch (e) {}
    clearToken();
    return {};
  },

  resendCode: async (email) => {
    const sb = _requireAuthClient("Sign-in");
    const { error } = await sb.auth.resend({
      type: "signup",
      email: String(email || "").trim().toLowerCase()
    });
    if (error) throw _mapAuthError(error, "resend");
    return {};
  },

  /* Sign in. Resolves { token, user: { name, email, role } }.
     Role always comes from profiles, never from the login toggle. */
  login: async (email, password) => {
    const sb = _requireAuthClient("Sign-in");
    const cleanEmail = String(email || "").trim().toLowerCase();

    /* Respect the remember-me checkbox when present. */
    try {
      const rememberBox = document.getElementById("remember");
      if (rememberBox) window.__hmsRemember = !!rememberBox.checked;
    } catch (e) {}

    const previousEmail = getMyEmail();
    const { data, error } = await sb.auth.signInWithPassword({
      email: cleanEmail,
      password
    });
    if (error) throw _mapAuthError(error, "login");
    if (!data || !data.session || !data.user) {
      throw _authError("NotAuthorizedException", "Invalid username or password.");
    }

    let profile;
    try {
      profile = await _loadProfile(sb, data.user);
    } catch (profileError) {
      try { await sb.auth.signOut(); } catch (e) {}
      clearToken();
      throw _authError("ProfileError",
        "Your account is ready, but the hospital profile could not be loaded. " +
        "Make sure supabase/schema.sql has been run, then try again.");
    }

    if (previousEmail && previousEmail !== cleanEmail) _clearIdentityCache();
    try {
      const store = window.__hmsRemember === false ? sessionStorage : localStorage;
      const other = store === localStorage ? sessionStorage : localStorage;
      other.removeItem("hms_email");
      store.setItem("hms_email", cleanEmail);
    } catch (e) {}

    const role = ["admin", "doctor", "patient"].indexOf(profile.role) !== -1
      ? profile.role
      : "patient";
    const name = profile.full_name ||
      (data.user.user_metadata &&
        (data.user.user_metadata.full_name || data.user.user_metadata.name)) ||
      cleanEmail;

    return {
      token: data.session.access_token,
      user: { name, email: cleanEmail, role }
    };
  },

  /* Forgot password. Supabase emails the recovery code/link.
     For the page's 6-digit code step, the Supabase "Reset password"
     email template must include {{ .Token }} (see SUPABASE_SETUP.md).
     Resolves { destination }. */
  forgotPassword: async (email) => {
    const sb = _requireAuthClient("Sign-in");
    const cleanEmail = String(email || "").trim().toLowerCase();
    const { error } = await sb.auth.resetPasswordForEmail(cleanEmail);
    if (error) throw _mapAuthError(error, "forgot");
    return { destination: cleanEmail };
  },

  /* Verify the recovery code, then set the new password. */
  confirmPassword: async (email, code, newPassword) => {
    const sb = _requireAuthClient("Sign-in");
    const cleanEmail = String(email || "").trim().toLowerCase();
    const { error: verifyError } = await sb.auth.verifyOtp({
      email: cleanEmail,
      token: String(code || "").trim(),
      type: "recovery"
    });
    if (verifyError) throw _mapAuthError(verifyError, "confirmPassword");

    const { error: updateError } = await sb.auth.updateUser({
      password: newPassword
    });
    try { await sb.auth.signOut(); } catch (e) {}
    clearToken();
    if (updateError) throw _mapAuthError(updateError, "confirmPassword");
    return {};
  },

  /* End the Supabase session and drop local identity state.
     ui.js also clears hms_user/hms_role on logout. */
  signOut: async () => {
    const sb = _sb();
    if (sb) {
      try { await sb.auth.signOut(); } catch (e) {}
    }
    clearToken();
    _clearIdentityCache();
    try {
      localStorage.removeItem("hms_email");
      sessionStorage.removeItem("hms_email");
    } catch (e) {}
  }
};

/* ── Toast helper ──────────────────────────────────────────────────
   ui.js (loaded before this file on every app page) provides the rich
   toast. This minimal fallback is installed ONLY when ui.js is
   absent, matching the old api.js behaviour. */
if (typeof window.showToast !== "function") {
  window.showToast = function (msg, type = "info") {
    let toast = document.getElementById("toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "toast";
      toast.className = "toast";
      document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.className = "toast toast-" + type + " show";
    clearTimeout(toast._t);
    toast._t = setTimeout(() => toast.classList.remove("show"), 3500);
  };
}
