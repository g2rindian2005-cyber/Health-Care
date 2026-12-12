// HealthCare — send-report Edge Function (optional email service)
//
// Sends lab report, prescription, and complete patient-history emails
// through SMTP. Deploy it only if email reports are needed; the rest
// of the app works without it, and the frontend shows a clear
// "email service is not deployed" message instead of marking
// anything as sent.
//
// Required Supabase secrets (Dashboard → Edge Functions → Secrets,
// or `supabase secrets set ...`):
//   SMTP_HOST      e.g. smtp.gmail.com
//   SMTP_USERNAME  SMTP login user
//   SMTP_PASSWORD  SMTP password / Gmail App Password (16 chars, no spaces)
//   SMTP_FROM      From address, e.g. "Health Care Hospital <you@gmail.com>"
// Optional:
//   SMTP_PORT      default 587 (465 uses implicit TLS)
//
// SUPABASE_URL and the API keys are provided automatically by
// Supabase (legacy SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY, or
// the newer SUPABASE_PUBLISHABLE_KEYS / SUPABASE_SECRET_KEYS). The
// service/secret key is used only inside this function to read the
// report and, AFTER a successful send, mark report_sent_at /
// report_sent_to. It must never be placed in frontend code.

import { createClient } from "npm:@supabase/supabase-js@2";
import nodemailer from "npm:nodemailer@6.9.14";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function fullName(row: Record<string, unknown> | null | undefined): string {
  if (!row) return "";
  return `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim();
}

function formatDate(value: unknown): string {
  if (!value) return "—";
  return String(value).slice(0, 16).replace("T", " ");
}

function money(value: unknown): string {
  const n = Number(value ?? 0);
  return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

function shell(title: string, innerHtml: string): string {
  return `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a">
    <div style="max-width:680px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0">
      <div style="background:#0b1f4d;color:#ffffff;padding:22px 26px">
        <div style="font-size:22px;font-weight:800">HealthCare</div>
        <div style="font-size:13px;opacity:.82;margin-top:4px">Health Care Hospital</div>
      </div>
      <div style="padding:26px">
        <h1 style="font-size:20px;margin:0 0 18px">${escapeHtml(title)}</h1>
        ${innerHtml}
        <p style="font-size:12px;color:#64748b;margin-top:26px">
          This is an automated report email from Health Care Hospital.
          Please contact the hospital if any detail looks wrong.
        </p>
      </div>
    </div>
  </body>
</html>`;
}

function rowsHtml(rows: Array<[string, unknown]>): string {
  return `<table style="width:100%;border-collapse:collapse;font-size:14px">
    ${rows.map(([label, value]) => `
      <tr>
        <td style="padding:9px 10px;border-bottom:1px solid #e2e8f0;color:#64748b;width:38%">${escapeHtml(label)}</td>
        <td style="padding:9px 10px;border-bottom:1px solid #e2e8f0;font-weight:600">${escapeHtml(value ?? "—")}</td>
      </tr>`).join("")}
  </table>`;
}

function listHtml(title: string, items: string[]): string {
  if (!items.length) return "";
  return `<h2 style="font-size:16px;margin:24px 0 10px">${escapeHtml(title)}</h2>
    <ul style="margin:0;padding-left:20px;font-size:14px;line-height:1.65">
      ${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}
    </ul>`;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json(405, { error: "Method not allowed" });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  // Newer Supabase projects provide publishable/secret keys as JSON
  // dictionaries; older ones provide the legacy anon/service-role
  // keys. Prefer the new keys, fall back to the legacy ones.
  const keyFromDict = (name: string): string => {
    try {
      const dict = JSON.parse(Deno.env.get(name) ?? "{}");
      const values = Object.values(dict);
      if (values.length && typeof values[0] === "string") return values[0];
    } catch { /* ignore */ }
    return "";
  };
  const anonKey = (Deno.env.get("HC_PUBLISHABLE_KEY") ?? "") ||
    keyFromDict("SUPABASE_PUBLISHABLE_KEYS") ||
    (Deno.env.get("SUPABASE_ANON_KEY") ?? "");
  const serviceRoleKey = (Deno.env.get("HC_SECRET_KEY") ?? "") ||
    keyFromDict("SUPABASE_SECRET_KEYS") ||
    (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
  const smtpHost = Deno.env.get("SMTP_HOST") ?? "";
  const smtpUsername = Deno.env.get("SMTP_USERNAME") ?? "";
  const smtpPassword = Deno.env.get("SMTP_PASSWORD") ?? "";
  const smtpFrom = Deno.env.get("SMTP_FROM") ?? "";
  const smtpPort = Number(Deno.env.get("SMTP_PORT") ?? "587");

  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return json(500, { error: "Email service is not configured" });
  }
  if (!smtpHost || !smtpUsername || !smtpPassword || !smtpFrom) {
    return json(500, {
      error:
        "Email service is not configured. Set SMTP_HOST, SMTP_USERNAME, SMTP_PASSWORD and SMTP_FROM as Edge Function secrets.",
    });
  }

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) {
    return json(401, { error: "Please sign in again" });
  }

  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return json(400, { error: "Invalid request body" });
  }

  const type = String(payload.type ?? "");
  if (!["lab_report", "prescription", "patient_history"].includes(type)) {
    return json(400, { error: "Unknown report type" });
  }

  // Verify the caller with their own JWT.
  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData?.user?.email) {
    return json(401, { error: "Please sign in again" });
  }

  const callerEmail = userData.user.email.toLowerCase();
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false },
  });

  // Read the caller's own profile with their JWT (RLS allows reading
  // your own row), so permission checks do not depend on the
  // service/secret key being recognised.
  const { data: profile, error: profileError } = await userClient
    .from("profiles")
    .select("role, email")
    .eq("id", userData.user.id)
    .maybeSingle();
  const role = String(profile?.role ?? "patient");
  const roleNote = profileError
    ? `, profile read error: ${profileError.message}`
    : (profile ? "" : ", profile row not found");

  const [{ data: ownPatient }, { data: ownDoctor }] = await Promise.all([
    userClient.from("patients").select("patient_id")
      .ilike("email", callerEmail).maybeSingle(),
    userClient.from("doctors").select("doctor_id")
      .ilike("email", callerEmail).maybeSingle(),
  ]);
  const ownPatientId = ownPatient?.patient_id ?? null;
  const ownDoctorId = ownDoctor?.doctor_id ?? null;

  async function doctorRelatedToPatient(patientId: number): Promise<boolean> {
    if (!ownDoctorId) return false;
    const { data } = await userClient
      .from("assignments")
      .select("assignment_id")
      .eq("doctor_id", ownDoctorId)
      .eq("patient_id", patientId)
      .limit(1);
    return Boolean(data?.length);
  }

  async function canSendForPatient(
    patientId: number,
    doctorId?: number | null,
    allowDoctor = true,
  ): Promise<boolean> {
    if (role === "admin") return true;
    if (role === "patient") return ownPatientId === patientId;
    if (role === "doctor" && allowDoctor) {
      if (doctorId && ownDoctorId === doctorId) return true;
      return await doctorRelatedToPatient(patientId);
    }
    return false;
  }

  let patient: Record<string, unknown> | null = null;
  let subject = "";
  let html = "";
  let markTable: "lab_orders" | "prescriptions" | null = null;
  let markColumn = "";
  let markId: number | null = null;

  try {
    if (type === "lab_report") {
      const orderId = Number(payload.order_id);
      if (!orderId) return json(400, { error: "order_id is required" });

      const { data: order } = await userClient
        .from("lab_orders")
        .select("*")
        .eq("order_id", orderId)
        .maybeSingle();
      if (!order) return json(404, { error: "Lab order not found" });
      if (!(await canSendForPatient(order.patient_id, order.ordered_by))) {
        return json(403, { error: `You cannot send this report (signed in as ${callerEmail}, role ${role}${roleNote})` });
      }

      const [{ data: patientRow }, { data: test }, { data: doctor }] =
        await Promise.all([
          userClient.from("patients").select("*")
            .eq("patient_id", order.patient_id).maybeSingle(),
          userClient.from("lab_tests").select("*")
            .eq("test_id", order.test_id).maybeSingle(),
          order.ordered_by
            ? userClient.from("doctors").select("*")
              .eq("doctor_id", order.ordered_by).maybeSingle()
            : Promise.resolve({ data: null }),
        ]);
      patient = patientRow;
      subject = `Lab Report — ${test?.test_name ?? "Laboratory Test"} | Health Care Hospital`;
      html = shell("Lab Report", rowsHtml([
        ["Patient", `${fullName(patient)} (PID-${String(order.patient_id).padStart(4, "0")})`],
        ["Test", test?.test_name ?? "—"],
        ["Category", test?.category ?? "—"],
        ["Status", order.status],
        ["Result", order.result_value
          ? `${order.result_value} ${test?.unit ?? ""}`.trim()
          : "—"],
        ["Normal range", test?.normal_range ?? "—"],
        ["Ordered by", doctor ? fullName(doctor) : "—"],
        ["Order date", formatDate(order.order_date)],
        ["Report date", formatDate(order.report_date)],
        ["Remarks", order.remarks ?? "—"],
      ]));
      markTable = "lab_orders";
      markColumn = "order_id";
      markId = orderId;
    } else if (type === "prescription") {
      const prescriptionId = Number(payload.prescription_id);
      if (!prescriptionId) {
        return json(400, { error: "prescription_id is required" });
      }

      const { data: prescription } = await userClient
        .from("prescriptions")
        .select("*")
        .eq("prescription_id", prescriptionId)
        .maybeSingle();
      if (!prescription) return json(404, { error: "Prescription not found" });
      if (!(await canSendForPatient(
        prescription.patient_id,
        prescription.doctor_id,
      ))) {
        return json(403, { error: `You cannot send this prescription (signed in as ${callerEmail}, role ${role}${roleNote})` });
      }

      const [{ data: patientRow }, { data: medicine }, { data: doctor }] =
        await Promise.all([
          userClient.from("patients").select("*")
            .eq("patient_id", prescription.patient_id).maybeSingle(),
          userClient.from("medicines").select("*")
            .eq("medicine_id", prescription.medicine_id).maybeSingle(),
          prescription.doctor_id
            ? userClient.from("doctors").select("*")
              .eq("doctor_id", prescription.doctor_id).maybeSingle()
            : Promise.resolve({ data: null }),
        ]);
      patient = patientRow;
      subject = `Prescription — ${medicine?.medicine_name ?? "Medicine"} | Health Care Hospital`;
      html = shell("Prescription", rowsHtml([
        ["Patient", `${fullName(patient)} (PID-${String(prescription.patient_id).padStart(4, "0")})`],
        ["Medicine", medicine?.medicine_name ?? "—"],
        ["Quantity", `${prescription.quantity} ${medicine?.unit ?? ""}`.trim()],
        ["Dosage", prescription.dosage ?? "—"],
        ["Frequency", prescription.frequency ?? "—"],
        ["Duration", prescription.duration_days
          ? `${prescription.duration_days} days`
          : "—"],
        ["Status", prescription.status],
        ["Doctor", doctor ? fullName(doctor) : "—"],
        ["Prescribed date", formatDate(prescription.prescribed_date)],
        ["Remarks", prescription.remarks ?? "—"],
      ]));
      markTable = "prescriptions";
      markColumn = "prescription_id";
      markId = prescriptionId;
    } else {
      const patientId = Number(payload.patient_id);
      if (!patientId) return json(400, { error: "patient_id is required" });
      // Complete history: admin or the patient themselves only.
      if (!(await canSendForPatient(patientId, null, false))) {
        return json(403, { error: `You cannot send this history report (signed in as ${callerEmail}, role ${role}${roleNote})` });
      }

      const { data: patientRow } = await userClient
        .from("patients")
        .select("*")
        .eq("patient_id", patientId)
        .maybeSingle();
      if (!patientRow) return json(404, { error: "Patient not found" });
      const historyPatient = patientRow;
      patient = historyPatient;

      const [
        { data: assignments },
        { data: diseases },
        { data: labOrders },
        { data: prescriptions },
        { data: bills },
        { data: payments },
        { data: doctors },
        { data: tests },
        { data: medicines },
      ] = await Promise.all([
        userClient.from("assignments").select("*").eq("patient_id", patientId)
          .order("appointment_date", { ascending: false }),
        userClient.from("diseases").select("*").eq("patient_id", patientId)
          .order("diagnosis_date", { ascending: false }),
        userClient.from("lab_orders").select("*").eq("patient_id", patientId)
          .order("order_date", { ascending: false }),
        userClient.from("prescriptions").select("*").eq("patient_id", patientId)
          .order("prescribed_date", { ascending: false }),
        userClient.from("bills").select("*").eq("patient_id", patientId)
          .order("bill_date", { ascending: false }),
        userClient.from("payments").select("*").eq("patient_id", patientId),
        userClient.from("doctors").select("doctor_id, first_name, last_name, specialization"),
        userClient.from("lab_tests").select("test_id, test_name, unit"),
        userClient.from("medicines").select("medicine_id, medicine_name, unit"),
      ]);

      const doctorName = new Map(
        (doctors ?? []).map((d: Record<string, unknown>) => [
          d.doctor_id,
          `${fullName(d)}${d.specialization ? ` (${d.specialization})` : ""}`,
        ]),
      );
      const testName = new Map(
        (tests ?? []).map((t: Record<string, unknown>) => [t.test_id, t]),
      );
      const medicineName = new Map(
        (medicines ?? []).map((m: Record<string, unknown>) => [
          m.medicine_id,
          m.medicine_name,
        ]),
      );
      const totalBilled = (bills ?? []).reduce(
        (sum: number, b: Record<string, unknown>) => sum + Number(b.net_amount ?? 0),
        0,
      );
      const totalPaid = (payments ?? []).reduce(
        (sum: number, p: Record<string, unknown>) => sum + Number(p.amount_paid ?? 0),
        0,
      );

      subject = `Patient History Report — ${fullName(historyPatient)} | Health Care Hospital`;
      html = shell(
        "Patient History Report",
        rowsHtml([
          ["Patient", `${fullName(historyPatient)} (PID-${String(patientId).padStart(4, "0")})`],
          ["Date of birth", historyPatient.date_of_birth ?? "—"],
          ["Gender", historyPatient.gender ?? "—"],
          ["Blood group", historyPatient.blood_group ?? "—"],
          ["Phone", historyPatient.phone ?? "—"],
          ["Email", historyPatient.email ?? "—"],
          ["Registered", formatDate(historyPatient.registration_date)],
          ["Total billed", money(totalBilled)],
          ["Total paid", money(totalPaid)],
          ["Balance due", money(totalBilled - totalPaid)],
        ]) +
        listHtml("Appointments", (assignments ?? []).map(
          (a: Record<string, unknown>) =>
            `${formatDate(a.appointment_date)} — ${doctorName.get(a.doctor_id) ?? "Doctor"} — ${a.status}`,
        )) +
        listHtml("Diseases / Diagnoses", (diseases ?? []).map(
          (d: Record<string, unknown>) =>
            `${d.diagnosis_date ?? ""} — ${d.disease_name} (${d.severity}, ${d.status})`,
        )) +
        listHtml("Lab Reports", (labOrders ?? []).map(
          (o: Record<string, unknown>) => {
            const test = testName.get(o.test_id) as
              | Record<string, unknown>
              | undefined;
            return `${formatDate(o.order_date)} — ${test?.test_name ?? "Lab test"} — ${o.status}` +
              (o.result_value
                ? ` — Result: ${o.result_value} ${test?.unit ?? ""}`.trimEnd()
                : "");
          },
        )) +
        listHtml("Prescriptions", (prescriptions ?? []).map(
          (p: Record<string, unknown>) =>
            `${formatDate(p.prescribed_date)} — ${medicineName.get(p.medicine_id) ?? "Medicine"} x${p.quantity} — ${p.dosage ?? ""} ${p.frequency ?? ""} (${p.status})`,
        )) +
        listHtml("Bills", (bills ?? []).map(
          (b: Record<string, unknown>) =>
            `${formatDate(b.bill_date)} — ${b.description} — ${money(b.net_amount)} (${b.status})`,
        )),
      );
    }
  } catch (error) {
    console.error("send-report data error", error);
    return json(500, { error: "Could not prepare the report email" });
  }

  const patientEmail = String(patient?.email ?? "").trim().toLowerCase();
  if (!patientEmail) {
    return json(400, {
      error:
        "The patient has no email address on file — add an email to the patient record first",
    });
  }

  // Send first. Nothing is marked as sent before this succeeds.
  try {
    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: smtpPort === 465,
      auth: { user: smtpUsername, pass: smtpPassword },
    });
    await transporter.sendMail({
      from: smtpFrom,
      to: patientEmail,
      subject,
      html,
      text: subject,
    });
  } catch (error) {
    console.error("send-report SMTP error", error);
    return json(502, {
      error: "Could not send the report email. Nothing was marked as sent.",
    });
  }

  const sentAt = new Date().toISOString();
  let warning: string | undefined;
  if (markTable && markId) {
    const { error: markError } = await admin
      .from(markTable)
      .update({ report_sent_at: sentAt, report_sent_to: patientEmail })
      .eq(markColumn, markId);
    if (markError) {
      console.error("send-report mark-sent error", markError);
      warning = "Email was sent, but the sent status could not be saved.";
    }
  }

  return json(200, {
    message: "Report email sent",
    email: patientEmail,
    report_sent_at: sentAt,
    ...(warning ? { warning } : {}),
  });
});
