# TezMail Admin (Firebase Hosting)

Features: live stats; **सभी मेल** (every incoming mail across all addresses, with the detected website name, sender, subject, time); open any mail to read its body, attachments and the auto-detected OTP/code/password; **पते** tab to see/delete any address; **रिपोर्ट** tab for user abuse reports. One Google account only (sonukumarbank9876@gmail.com), enforced both in the browser and again in the Worker (verifyFirebase) so nobody else can call the admin API.

## Deploy
1. Firebase Console → create project → Authentication → enable **Google** sign-in → add sonukumarbank9876@gmail.com; Add Web App → copy config.
2. Fill `firebase-config.js` (firebase keys, projectId, appId) and `WORKER_API` = https://tezmail.xyz
3. In the Worker set vars `FIREBASE_PROJECT_ID`, `ADMIN_EMAIL=sonukumarbank9876@gmail.com`, `ADMIN_ORIGIN=https://<your-project>.web.app`.
4. `firebase deploy --only hosting` (run from this /admin folder).
