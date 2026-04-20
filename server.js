require("dotenv").config();

const express = require("express");
const cors    = require("cors");
const axios   = require("axios");
const paypal  = require("@paypal/checkout-server-sdk");

const app  = express();
const PORT = process.env.PORT || 5000;

/* =========================
   CORS
========================= */
app.use(cors({
  origin: [
    "http://localhost:5173",
    "http://localhost:3000",
    "http://127.0.0.1:5173",
  ],
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
}));

app.use(express.json());

/* =========================
   HOME
========================= */
app.get("/", (req, res) => {
  res.send("Lineo backend running 🚀");
});

/* =========================
   PAYPAL CLIENT — UNCHANGED
========================= */
const Environment =
  process.env.NODE_ENV === "production"
    ? paypal.core.LiveEnvironment
    : paypal.core.SandboxEnvironment;

const client = new paypal.core.PayPalHttpClient(
  new Environment(
    process.env.PAYPAL_CLIENT_ID,
    process.env.PAYPAL_SECRET
  )
);

/* =========================
   CREATE ORDER — UNCHANGED
========================= */
app.post("/paypal/create-order", async (req, res) => {
  const { amount } = req.body;

  const request = new paypal.orders.OrdersCreateRequest();
  request.prefer("return=representation");

  request.requestBody({
    intent: "CAPTURE",
    purchase_units: [
      {
        amount: {
          currency_code: "USD",
          value: amount,
        },
      },
    ],
    application_context: {
      return_url: "http://localhost:5173/success",
      cancel_url: "http://localhost:5173/marketplace",
    },
  });

  try {
    const order = await client.execute(request);
    res.json(order.result);
  } catch (err) {
    console.error("Create order error:", err);
    res.status(500).json({ error: "PayPal order failed" });
  }
});

/* =========================
   CAPTURE + SAVE PAYMENT
   ADDED: looks up the product's uploader_email from Supabase,
   then saves it as seller_email in the payments row.
   This is what the Wallet page queries to show earnings.
   All existing payment fields UNCHANGED.
========================= */
app.post("/paypal/capture-order", async (req, res) => {
  const { orderID, product_id, amount, user_email } = req.body;

  if (!orderID || !product_id || !user_email) {
    return res.status(400).json({ error: "Missing required payment fields" });
  }

  const request = new paypal.orders.OrdersCaptureRequest(orderID);
  request.requestBody({});

  try {
    const capture = await client.execute(request);

    // ── Look up who uploaded this product (for wallet earnings) ──
    let seller_email = null;
    try {
      const productRes = await axios.get(
        `${process.env.SUPABASE_URL}/rest/v1/products?id=eq.${encodeURIComponent(product_id)}&select=uploader_email`,
        {
          headers: {
            apikey:        process.env.SUPABASE_SERVICE_KEY,
            Authorization: `Bearer ${process.env.SUPABASE_SERVICE_KEY}`,
          },
        }
      );
      if (productRes.data && productRes.data.length > 0) {
        seller_email = productRes.data[0].uploader_email || null;
      }
    } catch (lookupErr) {
      // Non-fatal: wallet earnings won't show this sale but payment still records
      console.warn("Seller lookup warning:", lookupErr.message);
    }

    const payment = {
      user_email,                    // buyer — UNCHANGED
      product_id,                    // UNCHANGED
      amount,                        // UNCHANGED
      method:         "paypal",      // UNCHANGED
      transaction_id: capture.result.id, // UNCHANGED
      status:         "success",     // UNCHANGED
      seller_email,                  // NEW — enables wallet earnings query
    };

    console.log("✅ PAYMENT CAPTURED:", payment);

    await axios.post(
      `${process.env.SUPABASE_URL}/rest/v1/payments`,
      payment,
      {
        headers: {
          apikey:         process.env.SUPABASE_SERVICE_KEY,
          Authorization:  `Bearer ${process.env.SUPABASE_SERVICE_KEY}`,
          "Content-Type": "application/json",
        },
      }
    );

    res.json({ status: "success" });

  } catch (err) {
    console.error("Capture error:", err.response?.data || err.message);
    res.status(500).json({ error: "Capture failed" });
  }
});

/* =========================
   CHECK PAYMENT — UNCHANGED
========================= */
app.get("/check-payment", async (req, res) => {
  const { user_email, product_id } = req.query;

  try {
    const response = await axios.get(
      `${process.env.SUPABASE_URL}/rest/v1/payments` +
      `?user_email=eq.${encodeURIComponent(user_email)}` +
      `&product_id=eq.${encodeURIComponent(product_id)}` +
      `&status=eq.success`,
      {
        headers: {
          apikey:        process.env.SUPABASE_SERVICE_KEY,
          Authorization: `Bearer ${process.env.SUPABASE_SERVICE_KEY}`,
        },
      }
    );

    const hasPaid = response.data.length > 0;
    res.json({ hasPaid });

  } catch (err) {
    console.error("Check payment error:", err.response?.data || err.message);
    res.status(500).json({ error: "Check failed" });
  }
});

/* =========================
   START SERVER
========================= */
app.listen(PORT, () => {
  console.log(`✅ Lineo backend running on port ${PORT}`);
});

