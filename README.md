# KINGMASHA GAMING STORE

A starter storefront for permitted digital products/services, with M-Pesa STK Push and order status/delivery page plus email delivery.

## Important before going live
- This is a starter project, not a live payment account. You must register for Safaricom Daraja, configure credentials, and deploy the backend on a public HTTPS host.
- Use Daraja sandbox first. Do not switch `MPESA_ENV=production` until Safaricom has approved your production app and callback URL.
- Account transfers/sales that violate a game's publisher terms are not supported. Only list products/services you have the right to sell.
- The sample uses in-memory order storage. It is for local testing only. Replace `orders = new Map()` with a persistent database (PostgreSQL, MySQL, etc.) before accepting real payments.
- Set up email SMTP to enable email delivery. The order page provides the customer dashboard-style status and delivery view.
- Protect digital download URLs. The sample links in `products.json` are placeholders; replace them with your own permitted files on private/object storage and issue short-lived signed download links in production.
- Have your store's terms, refund policy, privacy notice, and support contact ready.

## Run locally
1. Install Node.js 20 or newer.
2. Run `npm install`.
3. Copy `.env.example` to `.env` and fill in your Daraja sandbox and SMTP settings.
4. Set `MPESA_CALLBACK_URL` to a public HTTPS URL that routes to `/api/mpesa/callback`. For local testing, use a secure tunnel.
5. Run `npm start`.
6. Open `http://localhost:3000`.

## Edit your products
Edit `products.json`. `price` is in KSh. `deliveryValue` is a download URL or a message. Never put passwords, account credentials, or private customer data in this file.

## Production checklist
- Persistent database with unique payment/receipt constraints and idempotent callback processing.
- Verify callback authenticity as supported by Safaricom and reconcile payments against the Daraja transaction/status APIs before fulfillment.
- Use HTTPS, secrets manager, backups, monitoring, fraud controls, and rate limits.
- Store only necessary customer data and define retention/deletion rules.
- Test success, cancellation, timeout, duplicate callback, wrong amount, and wrong phone cases in sandbox.
