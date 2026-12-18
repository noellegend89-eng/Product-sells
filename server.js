require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const nodemailer = require("nodemailer");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const app = express();
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "30kb" }));
app.use(express.static(path.join(__dirname, "public")));
app.use("/api/", rateLimit({ windowMs: 60_000, max: 30 }));

const PORT = process.env.PORT || 3000;
const orders = new Map(); // Demo storage only. Use a persistent database in production.
const products = JSON.parse(fs.readFileSync(path.join(__dirname, "products.json"), "utf8"));

function requiredEnv(keys) {
  const missing = keys.filter(k => !process.env[k]);
  if (missing.length) throw new Error("Missing configuration: " + missing.join(", "));
}
function tokenFor(orderId) {
  return crypto.createHmac("sha256", process.env.ORDER_TOKEN_SECRET || "development-only")
    .update(orderId).digest("hex");
}
function publicOrder(o) {
  return { id:o.id, status:o.status, productName:o.productName, amount:o.amount,
    email:o.email, createdAt:o.createdAt, delivery:o.status === "PAID" ? o.delivery : null };
}
async function mpesaToken() {
  requiredEnv(["MPESA_CONSUMER_KEY","MPESA_CONSUMER_SECRET"]);
  const host = process.env.MPESA_ENV === "production"
    ? "https://api.safaricom.co.ke" : "https://sandbox.safaricom.co.ke";
  const auth = Buffer.from(process.env.MPESA_CONSUMER_KEY + ":" + process.env.MPESA_CONSUMER_SECRET).toString("base64");
  const r = await fetch(host + "/oauth/v1/generate?grant_type=client_credentials", {
    headers: { Authorization: "Basic " + auth }
  });
  const data = await r.json();
  if (!r.ok || !data.access_token) throw new Error("Could not authenticate with Daraja");
  return { token:data.access_token, host };
}
function mpesaPassword() {
  requiredEnv(["MPESA_SHORTCODE","MPESA_PASSKEY"]);
  const timestamp = new Date().toISOString().replace(/[-T:.Z]/g,"").slice(0,14);
  const password = Buffer.from(process.env.MPESA_SHORTCODE + process.env.MPESA_PASSKEY + timestamp).toString("base64");
  return { password, timestamp };
}
function normalizePhone(phone) {
  let p = String(phone || "").replace(/[^\d]/g,"");
  if (p.startsWith("0")) p = "254" + p.slice(1);
  if (p.startsWith("7") || p.startsWith("1")) p = "254" + p;
  if (!/^254[17]\d{8}$/.test(p)) throw new Error("Enter a valid Kenyan M-Pesa number, e.g. 0712345678");
  return p;
}

app.get("/api/products", (_req,res) => {
  res.json(products.filter(p => p.active).map(({id,name,description,price}) => ({id,name,description,price})));
});

app.post("/api/checkout", async (req,res) => {
  try {
    const { productId, email, phone } = req.body || {};
    const product = products.find(p => p.id === productId && p.active);
    if (!product) return res.status(400).json({error:"Product not found."});
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || ""))) return res.status(400).json({error:"Enter a valid email address."});
    const msisdn = normalizePhone(phone);
    const {token,host} = await mpesaToken();
    const {password,timestamp} = mpesaPassword();
    const orderId = "KM" + Date.now() + crypto.randomBytes(3).toString("hex").toUpperCase();
    const order = {id:orderId, productId, productName:product.name, amount:product.price,
      email:String(email).trim().toLowerCase(), phone:msisdn, status:"PENDING",
      createdAt:new Date().toISOString(), token:tokenFor(orderId)};
    orders.set(orderId, order);
    const callback = process.env.MPESA_CALLBACK_URL;
    requiredEnv(["MPESA_CALLBACK_URL"]);
    const payload = {
      BusinessShortCode: process.env.MPESA_SHORTCODE,
      Password: password, Timestamp: timestamp,
      TransactionType: process.env.MPESA_TRANSACTION_TYPE || "CustomerPayBillOnline",
      Amount: Math.max(1, Math.round(product.price)),
      PartyA: msisdn, PartyB: process.env.MPESA_SHORTCODE,
      PhoneNumber: msisdn, CallBackURL: callback,
      AccountReference: orderId.slice(0,12),
      TransactionDesc: "Digital product purchase"
    };
    const r = await fetch(host + "/mpesa/stkpush/v1/processrequest", {
      method:"POST", headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
      body:JSON.stringify(payload)
    });
    const data = await r.json();
    if (!r.ok || data.ResponseCode !== "0") {
      orders.delete(orderId);
      return res.status(502).json({error:data.errorMessage || data.ResponseDescription || "M-Pesa request failed."});
    }
    order.checkoutRequestId = data.CheckoutRequestID;
    res.json({message:"STK push sent. Enter your M-Pesa PIN on your phone to complete payment.", orderId, accessToken:order.token});
  } catch(e) {
    res.status(400).json({error:e.message || "Could not start checkout."});
  }
});

async function deliver(order) {
  const product = products.find(p => p.id === order.productId);
  if (!product || order.deliveredAt) return;
  order.delivery = product.deliveryValue;
  order.deliveredAt = new Date().toISOString();
  // Email is sent only after a successful Daraja callback.
  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
    const transporter = nodemailer.createTransport({
      host:process.env.SMTP_HOST, port:Number(process.env.SMTP_PORT || 587),
      secure:String(process.env.SMTP_SECURE) === "true",
      auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASS}
    });
    const content = product.type === "download"
      ? `Your purchase is ready: ${product.deliveryValue}`
      : product.deliveryValue;
    await transporter.sendMail({
      from:process.env.FROM_EMAIL || process.env.SMTP_USER,
      to:order.email, subject:`Your ${process.env.STORE_NAME || "KINGMASHA GAMING STORE"} order`,
      text:`Payment confirmed for ${product.name}.\n\n${content}\n\nOrder reference: ${order.id}`
    });
  }
}

app.post("/api/mpesa/callback", async (req,res) => {
  // Always acknowledge callback; validate result and match checkout request ID.
  res.json({ResultCode:0,ResultDesc:"Accepted"});
  try {
    const callback = req.body?.Body?.stkCallback;
    if (!callback) return;
    const order = [...orders.values()].find(o => o.checkoutRequestId === callback.CheckoutRequestID);
    if (!order || order.status === "PAID") return;
    if (Number(callback.ResultCode) !== 0) { order.status = "FAILED"; return; }
    const items = callback.CallbackMetadata?.Item || [];
    const amount = Number(items.find(x => x.Name === "Amount")?.Value);
    const receipt = items.find(x => x.Name === "MpesaReceiptNumber")?.Value;
    const phone = String(items.find(x => x.Name === "PhoneNumber")?.Value || "");
    if (amount !== order.amount || (phone && phone !== order.phone)) return;
    order.status = "PAID";
    order.mpesaReceipt = receipt || "";
    await deliver(order);
  } catch (e) { console.error("Callback processing error:", e.message); }
});

app.get("/api/orders/:id", (req,res) => {
  const order = orders.get(req.params.id);
  if (!order || !req.query.token || !crypto.timingSafeEqual(Buffer.from(String(req.query.token)), Buffer.from(order.token))) {
    return res.status(404).json({error:"Order not found."});
  }
  res.json(publicOrder(order));
});

app.get("*", (_req,res) => res.sendFile(path.join(__dirname,"public","index.html")));
app.listen(PORT, () => console.log(`Store running on port ${PORT}`));
