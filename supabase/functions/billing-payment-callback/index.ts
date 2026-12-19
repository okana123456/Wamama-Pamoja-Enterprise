import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}
function requireEnv(name: string) {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error(`Missing Supabase secret: ${name}`);
  return value;
}
function metadataValue(items: Array<{ Name: string; Value?: unknown }> = [], name: string) {
  return items.find(item => item.Name === name)?.Value ?? null;
}
function nextMonthLockDate(billingMonth: string) {
  const [year, month] = billingMonth.split("-").map(Number);
  return `${month === 12 ? year + 1 : year}-${String(month === 12 ? 1 : month + 1).padStart(2, "0")}-03T00:00:00+03:00`;
}
function validPaymentAmount(transaction: { amount: unknown; business_id: unknown; billing_month: string }, received: unknown) {
  const expected = Number(transaction.amount);
  if (received === null || received === undefined || received === "") return false;
  const actual = Number(received);
  if (!Number.isSafeInteger(expected) || expected <= 0 || !Number.isFinite(actual) || actual !== expected) return false;
  if (String(transaction.business_id) === "b3462eea-1c92-4411-9507-fb6c0b31ba28") {
    return expected === (transaction.billing_month >= "2027-01-01" ? 10000 : 6000);
  }
  return true;
}
Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);
  try {
    const serviceClient = createClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"));
    const payload = await req.json();
    const callback = payload?.Body?.stkCallback;
    if (!callback || typeof callback.CheckoutRequestID !== "string" || !callback.CheckoutRequestID) return json({ ok: false, error: "Invalid callback payload" }, 400);
    const { data: transaction, error: lookupError } = await serviceClient.from("pb_billing_transactions")
      .select("*").eq("checkout_request_id", callback.CheckoutRequestID).maybeSingle();
    if (lookupError) throw lookupError;
    if (!transaction) return json({ ok: false, error: "Matching transaction not found. Retry callback." }, 503);
    // Provider retries or late failure callbacks must never undo a paid bill.
    if (transaction.status === "paid") return json({ ok: true, alreadyPaid: true });
    const resultCode = Number(callback.ResultCode);
    if (!Number.isInteger(resultCode)) return json({ ok: false, error: "Invalid result code" }, 400);
    if (transaction.merchant_request_id && String(callback.MerchantRequestID || "") !== String(transaction.merchant_request_id)) return json({ ok: false, error: "Payment reference mismatch" }, 400);
    const items = callback.CallbackMetadata?.Item || [];
    const receipt = metadataValue(items, "MpesaReceiptNumber");
    const amount = metadataValue(items, "Amount");
    const phone = metadataValue(items, "PhoneNumber");
    if (resultCode === 0 && (!receipt || !validPaymentAmount(transaction, amount) || String(phone || "") !== String(transaction.phone))) {
      // Leave the bill unpaid for reconciliation; never accept a missing/short amount.
      return json({ ok: false, error: "Payment details or amount do not match this bill. Reconciliation required." }, 400);
    }
    const now = new Date().toISOString();
    if (resultCode === 0) {
      const { error } = await serviceClient.from("pb_billing_cycles").upsert({
        business_id: transaction.business_id, billing_month: transaction.billing_month,
        amount: Number(transaction.amount), status: "paid", paid_at: now,
        paid_until: nextMonthLockDate(transaction.billing_month), transaction_id: transaction.id,
        receipt_number: String(receipt), phone: String(phone),
      }, { onConflict: "business_id,billing_month" });
      if (error) throw error;
    }
    const { error } = await serviceClient.from("pb_billing_transactions").update({
      status: resultCode === 0 ? "paid" : "failed", merchant_request_id: callback.MerchantRequestID || null,
      result_code: resultCode, result_description: callback.ResultDesc || null,
      receipt_number: receipt ? String(receipt) : null, provider_payload: payload,
      paid_at: resultCode === 0 ? now : null,
    }).eq("id", transaction.id).neq("status", "paid");
    if (error) throw error;
    return json({ ok: true });
  } catch (error) {
    console.error("Billing callback failed", error);
    return json({ ok: false, error: "Callback processing failed. Retry required." }, 500);
  }
});
