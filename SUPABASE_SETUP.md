# HealthCare — Supabase Setup Guide

Follow these steps in order. No AWS account is needed. The free Supabase plan is enough to start.

> **Safety first:** The Supabase **anon key** is safe to paste in the frontend. **Never** put the `service_role` key or any SMTP password in frontend code, GitHub, or chat. SMTP values go only in Edge Function secrets (Step 8).

## Step 1 — Create a free Supabase project

1. Go to [supabase.com](https://supabase.com) and sign in (GitHub sign-in works).
2. Click **New project**.
3. Give it a name, for example `healthcare`.
4. Set a strong database password and save it somewhere safe. You do not paste this password into the app.
5. Choose the region closest to your users and click **Create new project**.
6. Wait until the project finishes setting up.

## Step 2 — Create the database tables

1. In the Supabase dashboard, open **SQL Editor** from the left sidebar.
2. Click **New query**.
3. Open the file `supabase/schema.sql` from this repo, copy the whole file, and paste it into the SQL editor.
4. Click **Run**.
5. You should see a success message. This creates all tables, security policies, triggers, and the lab-test + medicine catalogs.

Running `schema.sql` again later is safe: it does not duplicate the catalogs or overwrite medicine stock.

## Step 3 — Connect the frontend to Supabase

1. In Supabase, open **Project Settings → API**.
2. Copy the **Project URL**.
3. Copy the **anon public** key. Do **not** copy the `service_role` key.
4. Open `frontend/js/config.js` in this repo.
5. Paste your values:

   ```js
   window.HMS_CONFIG = {
     SUPABASE_URL: "https://your-project-ref.supabase.co",
     SUPABASE_ANON_KEY: "your-anon-public-key"
   };
   ```

6. Save the file.

## Step 4 — Turn on 6-digit email codes

The login and register pages ask for a 6-digit code. Supabase email templates must include that code:

1. In Supabase, open **Authentication → Email Templates**.
2. Open **Confirm signup**. Make sure the email body contains the token, for example add this line:

   ```html
   <p>Your confirmation code is: <strong>{{ .Token }}</strong></p>
   ```

3. Open **Reset password** and add the same line with `{{ .Token }}`.
4. Save both templates.
5. In **Authentication → Providers → Email**, keep **Confirm email** turned on if you want new users to confirm their email with the code. If you turn it off, new users can sign in immediately after registering.

Note: Supabase's built-in email sender has sending limits and is meant for testing. For real hospital use, configure your own SMTP sender in **Authentication → SMTP Settings**.

## Step 5 — Register the first user and make that user admin

1. Run the frontend locally or deploy it (Step 7), then open the site.
2. Click **Create account** and register with the email you want as the hospital admin.
3. Confirm the email code if asked, then sign in once. You will land in the patient area — this is normal before promotion.
4. Go back to Supabase **SQL Editor → New query**.
5. Paste this line, replace the email with your admin email, and click **Run**:

   ```sql
   update public.profiles set role = 'admin' where lower(email) = lower('you@example.com');
   ```

6. Sign out of HealthCare and sign in again. You should now land on the Admin dashboard.

## Step 6 — Add doctors and patients

### Doctors

1. Sign in as admin.
2. Open **Doctors → Add Doctor**.
3. Enter the doctor's details. **Use the same email address the doctor will register with.** This email is how the doctor login is matched to the doctor record.
4. Ask the doctor to open the site and **Create account** with that exact email.
5. When the doctor signs in, they automatically get the Doctor panel. They see only their own appointments and patients.

If a doctor registered before you created their doctor record, they start as a patient. Fix it in the SQL editor:

```sql
update public.profiles set role = 'doctor' where lower(email) = lower('doctor@example.com');
```

Then ask the doctor to sign out and sign in again.

### Patients

- Patients register themselves with **Create account**, then complete **My Profile**. Their patient record is matched to their login by email.
- Admin can also add patients from **Patients → Add Patient**. If you enter the patient's email there, the patient can later register with that same email and see their records.

## Step 7 — Deploy the frontend

Deploy the **`frontend/` folder as the site root**. Do not deploy the whole repo root as the website.

### Option A — GitHub Pages

1. Push this repo to GitHub.
2. In the repo, open **Settings → Pages**.
3. Under **Build and deployment**, choose **Deploy from a branch**.
4. Select your branch. If GitHub offers a folder choice, the published folder must contain the contents of `frontend/` at its root. The simplest setup is a repo (or branch) whose root is the `frontend/` contents.
5. Save, wait for the Pages URL, and open it.

### Option B — Netlify

1. Sign in to Netlify and choose **Add new site → Deploy manually**, or connect the GitHub repo.
2. Set the **publish directory** to `frontend`.
3. Deploy and open the Netlify URL.

After deploying, test in this order: register a patient, sign in as admin, add a doctor, register that doctor, book an appointment as the patient, and check the doctor sees it.

Also add your deployed site URL in Supabase under **Authentication → URL Configuration → Site URL** (and Redirect URLs if you use email links), so auth emails point to the right site.

## Step 8 — Optional: report emails (Edge Function)

Skip this step if you do not need report emails yet. The app works without it; email buttons will show a clear message that the email service is not deployed, and nothing will be marked as sent.

To enable lab report, prescription, and patient-history emails:

1. Install the Supabase CLI and sign in:

   ```bash
   supabase login
   supabase link --project-ref your-project-ref
   ```

2. Set the SMTP secrets. For Gmail, use an **App Password** (16 characters, no spaces) — not your normal Gmail password:

   ```bash
   supabase secrets set SMTP_HOST=smtp.gmail.com
   supabase secrets set SMTP_USERNAME=your-email@gmail.com
   supabase secrets set SMTP_PASSWORD=your-16-char-app-password
   supabase secrets set SMTP_FROM="Health Care Hospital <your-email@gmail.com>"
   ```

3. Deploy the function from this repo root:

   ```bash
   supabase functions deploy send-report
   ```

4. Test by sending a patient history report from **Patients → Patient History → Send to Patient Email**.

The function verifies the signed-in user, checks they are allowed to send that report, sends the email, and only then marks the report as sent. If sending fails, nothing is marked as sent.

## Troubleshooting

- **"Supabase is not configured yet"** — `frontend/js/config.js` still has placeholder values, or the file was not deployed. Recheck Step 3.
- **Login works but lands in the patient area** — the account role is still `patient`. For admin or doctor, run the SQL update in Step 5 or Step 6, then sign out and sign in again.
- **Doctor sees no appointments** — the doctor record email and the doctor's registered email must match exactly. Check both in the admin Doctors list.
- **No confirmation code in the email** — the email template is missing `{{ .Token }}`. Recheck Step 4. Also check the spam folder.
- **"Email service is not deployed yet"** — complete Step 8, or ignore it if you do not need report emails.
- **Data does not load after deploying** — make sure the deployed site root is the `frontend/` contents, `js/config.js` has your real Supabase values, and `schema.sql` was run in the same Supabase project.
