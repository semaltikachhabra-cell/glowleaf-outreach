# Glowleaf creator outreach

Upload the roster xlsx (sheets `Creators` and `Invitations`) and the app emails every creator on it, reads their replies from the inbox, negotiates within each creator's approved fee, escalates out-of-brief asks, and emails the manager one summary. No addresses are hardcoded; every recipient comes from the uploaded sheet.

- `POST /api/run`: JSON `{ "file_base64": "<xlsx>" }` or the raw xlsx body. 200 = started, 422 = bad file (manager told, nothing sent to creators).
- `GET /api/tick`: polls inbox, handles replies, sends reminders, sends summary (scheduled every 5 min by GitHub Actions; also called after each upload).
- `GET /api/status?run_id=...`: current state of a run.

Env vars: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` (Gmail OAuth, scope gmail.modify; get the token with `node scripts/get-token.js`), `GEMINI_API_KEY`, `BLOB_READ_WRITE_TOKEN` (Vercel Blob state), `TICK_SECRET`, optional `REMINDER_MINUTES` (default 30), `FROM_NAME`, `GEMINI_MODEL`.
`npm test` runs the scenario suite against an in-memory mailbox.
