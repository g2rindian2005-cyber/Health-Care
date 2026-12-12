# HealthCare — Hospital Management System

A complete hospital management system with separate **Admin**, **Patient**, and **Doctor** panels. Patients can register, book appointments, pay by UPI, join video visits, message their doctor, and view reports. Doctors see their own appointments and patients. Admin manages patients, doctors, diseases, billing, laboratory, and pharmacy.

**Status:** Migrated from AWS serverless (Lambda + DynamoDB + Cognito) to **Supabase** (PostgreSQL + Supabase Auth). The frontend design, pages, logo, and API method contract are unchanged; only the backend changed.

**Created by Gokul Rathod**

## 📥 Download the app

- **Android:** [Download APK](downloads/README.md#-android) — install on your phone.
- **Windows:** [Install from the website](downloads/README.md#-windows) — desktop icon, own window.
- **Website:** https://health-care-ngan.netlify.app/

See [downloads/README.md](downloads/README.md) for step-by-step install instructions.

## Features

- **Authentication & roles** — Email/password sign-up with email confirmation, forgot-password code flow, and role-based panels (Admin / Doctor / Patient). The role always comes from the account, never from the login toggle.
- **Patient panel** — My Appointments, Book Appointment (with UPI payment and 12-digit Transaction ID), appointment confirmation with a QR code that opens a public appointment card, My Profile, My Reports (lab reports + prescriptions), Messages, Find a Doctor, Consultation History, and video visit.
- **Doctor panel** — My Appointments with Join Video Call, My Patients, Consultation History, and Messages. A doctor sees only their own appointments and related patients.
- **Admin panel** — Dashboard with live statistics and charts, Patients, Doctors, Doctor Assignments, Diseases, Billing (bills, payments, pending dues), Laboratory (test catalog + orders), Pharmacy (medicine catalog, stock, prescriptions), Patient History with complete report email, Reports, and Settings.
- **Video calls** — Browser video visit with a patient-waiting notification for the doctor.
- **Email reports (optional)** — Lab report, prescription, and complete patient-history emails through a Supabase Edge Function using SMTP secrets. A report is marked as sent only after the email actually succeeds.
- **Security** — PostgreSQL Row Level Security on every table: admin has full access, patients see only their own records, doctors see only their own assignments and related records, and catalogs are read-only for signed-in users.

## Architecture

```text
Browser (static HTML/CSS/JS frontend)
  frontend/*.html, frontend/css/style.css
  frontend/js/api.js      → same 8 API objects the pages always used
  frontend/js/config.js   → Supabase Project URL + anon key (paste yours)
        │
        ▼
Supabase
  Supabase Auth           → email/password accounts
  PostgreSQL              → profiles, patients, doctors, assignments,
                            diseases, bills, payments, lab_tests,
                            lab_orders, medicines, prescriptions, messages
  Row Level Security      → admin / patient-own / doctor-own policies
  Edge Function           → supabase/functions/send-report (optional email)
```

How identity works:

- `profiles` stores each Auth user's role (`admin` / `patient` / `doctor`).
- A patient login is matched to the `patients` record by **email**.
- A doctor login is matched to the `doctors` record by **email**. Create the doctor record first with the same email the doctor will register with, and the signup trigger gives that account the doctor role automatically. Everyone else starts as a patient.
- The first admin is promoted with one SQL line after registering (see `SUPABASE_SETUP.md`).
- Human-readable IDs are preserved: patient 1 shows as `PID-0001`, doctor 1 as `DOC-0001`, and so on.

## Project structure

```text
frontend/                 Static website (deploy this folder)
  index.html              Landing page
  login.html              Patient / Doctor / Admin sign-in
  register.html           Create account
  dashboard.html          Admin dashboard
  patients/ doctors/ diseases/ billing/ laboratory/ pharmacy/
  patient/                Patient panel
  doctor/                 Doctor panel
  js/api.js               Supabase data layer (8 API objects)
  js/config.js            Paste Supabase URL + anon key here
  js/ui.js                Sidebar, topbar, notifications, toasts
supabase/
  schema.sql              Tables, RLS policies, triggers, seed catalogs
  functions/send-report/  Optional report-email Edge Function
SUPABASE_SETUP.md         Step-by-step setup guide
```

## Run locally

1. Complete the Supabase steps in [`SUPABASE_SETUP.md`](SUPABASE_SETUP.md) (create project, run `supabase/schema.sql`, paste URL + anon key into `frontend/js/config.js`).
2. Serve the frontend folder with any static server, for example:

   ```bash
   cd frontend
   python3 -m http.server 8000
   ```

3. Open `http://localhost:8000` in your browser.

For production, deploy the `frontend/` folder as the site root on GitHub Pages, Netlify, or any static host.

## Important notes

- The Supabase **anon key** is safe in `frontend/js/config.js` because Row Level Security protects the data.
- **Never** put the Supabase `service_role` key or any SMTP password in frontend code. SMTP values belong only in Edge Function secrets.
- The appointment QR code opens a public appointment-card link containing the appointment details in the URL, so anyone with that link can view the card. This is the existing reception-card behaviour.
- Lab test and medicine catalogs are seeded from the previous system's seed data by `schema.sql`.

## Tech stack

HTML, CSS, JavaScript, Supabase (PostgreSQL, Auth, Row Level Security, Edge Functions), Chart.js, Jitsi video.
