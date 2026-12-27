import crypto from "k6/crypto";
import http from "k6/http";
import { check } from "k6";

const targets = JSON.parse(__ENV.TARGETS);
export const options = {
  scenarios: { webhooks: { executor: "constant-arrival-rate", rate: Number(__ENV.RATE), timeUnit: "1s", duration: `${__ENV.SECONDS}s`, preAllocatedVUs: 50, maxVUs: 400 } },
  thresholds: { http_req_failed: ["rate==0"], dropped_iterations: ["count==0"] },
  summaryTrendStats: ["med", "p(95)", "p(99)", "max"],
};

export default function () {
  const at = Math.floor(Date.now() / 1000);
  const id = `pay_${__VU}_${__ITER}`;
  const body = JSON.stringify({ entity: "event", event: "payment.captured", created_at: at, payload: { payment: { entity: { id, amount: 99900, currency: "INR", status: "captured", order_id: null, method: "upi", fee: 2358, tax: 360, notes: [], created_at: at } } } });
  const response = http.post(targets[(__VU + __ITER) % targets.length], body, {
    tags: { name: "ingest" }, headers: { "content-type": "application/json", "x-razorpay-event-id": `evt_${id}`, "x-razorpay-signature": crypto.hmac("sha256", __ENV.SECRET, body, "hex") },
  });
  check(response, { accepted: (result) => result.status === 200 });
}
