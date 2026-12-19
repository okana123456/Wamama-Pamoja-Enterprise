import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function requireEnv(name: string) {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing Supabase secret: ${name}`);
  return value.trim();
}

function kenyaMonthStart() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());

  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  return `${year}-${month}-01`;
}

function darajaTimestamp() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(new Date());

  const pick = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "00";

  return `${pick("year")}${pick("month")}${pick("day")}${pick("hour")}${pick("minute")}${pick("second")}`;
}

function normalizeKenyaPhone(input: string) {
  let phone = String(input || "").replace(/\D/g, "");
  if (phone.startsWith("0")) phone = `254${phone.slice(1)}`;
  if (phone.startsWith("7") || phone.startsWith("1")) phone = `254${phone}`;

  if (!/^254(7|1)\d{8}$/.test(phone)) {
    throw new Error("Enter a valid Safaricom phone number, for example 07XXXXXXXX.");
  }

  return phone;
}

function amountForBillingMonth(businessId: string, billingMonth: string) {
  const amount = businessId === "b3462eea-1c92-4411-9507-fb6c0b31ba28"
    ? (billingMonth >= "2027-01-01" ? 10000 : 6000)
    : Number(requireEnv("BILLING_AMOUNT"));
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("Invalid subscription amount.");
  return amount;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return json({ ok: false, error: "Method not allowed" }, 405);
  }

  try {
    const supabaseUrl = requireEnv("SUPABASE_URL");
    const anonKey = requireEnv("SUPABASE_ANON_KEY");
    const serviceRoleKey = requireEnv("SUPABASE_SERVICE_ROLE_KEY");
    const authHeader = req.headers.get("Authorization") || "";

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });

    const serviceClient = createClient(supabaseUrl, serviceRoleKey);

    const { data: userData, error: userError } = await userClient.auth.getUser();

    if (userError || !userData.user) {
      return json({ ok: false, error: "Please sign in again." }, 401);
    }

    const { data: staff, error: staffError } = await serviceClient
      .from("pb_staff")
      .select("id,business_id,role,status")
      .eq("auth_user_id", userData.user.id)
      .maybeSingle();

    if (staffError || !staff) {
      return json({ ok: false, error: "Staff account was not found." }, 403);
    }

    if (!["admin", "ceo"].includes(staff.role) || staff.status !== "active") {
      return json({ ok: false, error: "Only an active admin or CEO can make this payment." }, 403);
    }

    if (!staff.business_id) {
      return json({ ok: false, error: "Business account is missing." }, 400);
    }

    const body = await req.json().catch(() => ({}));
    const phone = normalizeKenyaPhone(body.phone);
    const billingMonth = kenyaMonthStart();
    const businessId = String(staff.business_id);
    // The server chooses the rate from the bill month, never the browser amount.
    const amount = amountForBillingMonth(businessId, billingMonth);

    const { data: existingCycle, error: cycleReadError } = await serviceClient
      .from("pb_billing_cycles")
      .select("status")
      .eq("business_id", businessId)
      .eq("billing_month", billingMonth)
      .maybeSingle();

    if (cycleReadError) throw cycleReadError;
    if (existingCycle?.status === "paid") {
      return json({ ok: true, alreadyPaid: true, message: "This month is already paid." });
    }

    const consumerKey = requireEnv("DARAJA_CONSUMER_KEY");
    const consumerSecret = requireEnv("DARAJA_CONSUMER_SECRET");
    const shortcode = requireEnv("DARAJA_SHORTCODE");
    const passkey = requireEnv("DARAJA_PASSKEY");
    const transactionType = requireEnv("DARAJA_TRANSACTION_TYPE") || "CustomerPayBillOnline";
    const accountReference = requireEnv("BILLING_ACCOUNT_REFERENCE") || "RUDDERDATA";
    const description = requireEnv("BILLING_DESCRIPTION") || "Subscription payment";

    const tokenResponse = await fetch(
      "https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials",
      {
        headers: {
          Authorization: `Basic ${btoa(`${consumerKey}:${consumerSecret}`)}`,
        },
      },
    );

    const tokenData = await tokenResponse.json();

    if (!tokenResponse.ok || !tokenData.access_token) {
      return json(
        {
          ok: false,
          error: "Could not connect to Daraja authorization.",
          details: tokenData,
        },
        502,
      );
    }

    const timestamp = darajaTimestamp();
    const password = btoa(`${shortcode}${passkey}${timestamp}`);
    const callbackUrl = `${supabaseUrl}/functions/v1/billing-payment-callback`;

    const requestPayload = {
      BusinessShortCode: Number(shortcode),
      Password: password,
      Timestamp: timestamp,
      TransactionType: transactionType,
      Amount: amount,
      PartyA: Number(phone),
      PartyB: Number(shortcode),
      PhoneNumber: Number(phone),
      CallBackURL: callbackUrl,
      AccountReference: accountReference.slice(0, 12),
      TransactionDesc: description.slice(0, 100),
    };

    const stkResponse = await fetch(
      "https://api.safaricom.co.ke/mpesa/stkpush/v1/processrequest",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokenData.access_token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(requestPayload),
      },
    );

    const stkData = await stkResponse.json();
    const accepted = stkResponse.ok && String(stkData.ResponseCode) === "0";

    const { error: transactionSaveError } = await serviceClient.from("pb_billing_transactions").insert({
      business_id: businessId,
      billing_month: billingMonth,
      amount,
      phone,
      status: accepted ? "pending" : "failed",
      merchant_request_id: stkData.MerchantRequestID || null,
      checkout_request_id: stkData.CheckoutRequestID || null,
      result_description:
        stkData.ResponseDescription ||
        stkData.errorMessage ||
        stkData.errorCode ||
        null,
      provider_payload: stkData,
    });

    if (transactionSaveError) throw transactionSaveError;
    const { error: cycleSaveError } = await serviceClient.from("pb_billing_cycles").upsert(
      {
        business_id: businessId,
        billing_month: billingMonth,
        amount,
        status: accepted ? "pending" : "failed",
        phone,
      },
      { onConflict: "business_id,billing_month", ignoreDuplicates: true },
    );

    if (cycleSaveError) throw cycleSaveError;
    // Never let a second request overwrite a concurrently confirmed paid bill.
    const { error: pendingSaveError } = await serviceClient.from("pb_billing_cycles")
      .update({ amount, status: accepted ? "pending" : "failed", phone })
      .eq("business_id", businessId).eq("billing_month", billingMonth).neq("status", "paid");
    if (pendingSaveError) throw pendingSaveError;

    if (!accepted) {
      return json(
        {
          ok: false,
          error:
            stkData.errorMessage ||
            stkData.ResponseDescription ||
            "Payment prompt was not accepted.",
          details: stkData,
        },
        502,
      );
    }

    return json({
      ok: true,
      message: "Payment prompt sent. Complete it on the phone.",
      checkoutRequestId: stkData.CheckoutRequestID,
    });
  } catch (error) {
    return json(
      {
        ok: false,
        error: error.message || "Payment request failed.",
      },
      500,
    );
  }
});