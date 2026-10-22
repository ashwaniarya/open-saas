// Simulation of webhook scenarios with the re-fetch approach
// This mirrors the new logic where we re-fetch subscription state from Stripe

const scenarios = {
  A: {
    name: "deleted(X) → stale updated(X active)",
    events: [
      { type: "deleted", sub: "X" },
      { type: "updated", sub: "X", status: "active", plan: "pro" },
    ],
    stripeState: { X: "canceled" },
    expected: { status: "deleted", plan: null },
  },
  B: {
    name: "deleted(X) → stale updated(X active, cancel_at_period_end)",
    events: [
      { type: "deleted", sub: "X" },
      { type: "updated", sub: "X", status: "active", cape: true, plan: "pro" },
    ],
    stripeState: { X: "canceled" },
    expected: { status: "deleted", plan: null },
  },
  C: {
    name: "resubscribe: updated(Y) before invoice.paid(Y)",
    events: [
      { type: "deleted", sub: "X" },
      { type: "updated", sub: "Y", status: "active", plan: "hobby" },
      { type: "invoice.paid", sub: "Y", plan: "hobby" },
    ],
    stripeState: { X: "canceled", Y: "active" },
    activeSubs: ["Y"],
    expected: { status: "active", plan: "hobby" },
  },
  D: {
    name: "resubscribe, user cancels Y; invoice.paid lost/late",
    events: [
      { type: "deleted", sub: "X" },
      {
        type: "updated",
        sub: "Y",
        status: "active",
        cape: true,
        plan: "hobby",
      },
    ],
    stripeState: { X: "canceled", Y: "active" },
    activeSubs: ["Y"],
    expected: { status: "cancel_at_period_end", plan: "hobby" },
  },
  E: {
    name: "resubscribe Y active, THEN stale updated(X active, cape)",
    events: [
      { type: "deleted", sub: "X" },
      { type: "invoice.paid", sub: "Y", plan: "hobby" },
      { type: "updated", sub: "X", status: "active", cape: true, plan: "pro" },
    ],
    stripeState: { X: "canceled", Y: "active" },
    activeSubs: ["Y"],
    expected: { status: "active", plan: "hobby" },
  },
  F: {
    name: "resubscribe Y active, THEN stale updated(X past_due)",
    events: [
      { type: "deleted", sub: "X" },
      { type: "invoice.paid", sub: "Y", plan: "hobby" },
      { type: "updated", sub: "X", status: "past_due", plan: "pro" },
    ],
    stripeState: { X: "canceled", Y: "active" },
    activeSubs: ["Y"],
    expected: { status: "active", plan: "hobby" },
  },
  G: {
    name: "resubscribe Y active, THEN stale deleted(X) retry",
    events: [
      { type: "deleted", sub: "X" },
      { type: "invoice.paid", sub: "Y", plan: "hobby" },
      { type: "deleted", sub: "X" },
    ],
    stripeState: { X: "canceled", Y: "active" },
    activeSubs: ["Y"],
    expected: { status: "active", plan: "hobby" },
  },
  H: {
    name: "deleted(X) then stale invoice.paid(X renewal)",
    events: [
      { type: "deleted", sub: "X" },
      { type: "invoice.paid", sub: "X", plan: "pro" },
    ],
    stripeState: { X: "canceled" },
    activeSubs: [],
    expected: { status: "deleted", plan: null },
  },
};

function simulate(scenario) {
  const { events, stripeState, activeSubs = [], expected } = scenario;
  let user = { status: null, plan: null };

  for (const event of events) {
    if (event.type === "updated") {
      // Re-fetch logic: check if subscription is terminal in Stripe
      const liveStatus = stripeState[event.sub];
      const isTerminal =
        liveStatus === "canceled" || liveStatus === "incomplete_expired";

      if (isTerminal) {
        console.log(
          `  → Ignoring stale update for terminal sub ${event.sub}`,
        );
        continue;
      }

      let status = event.status === "active" ? "active" : event.status;
      if (status === "active" && event.cape) {
        status = "cancel_at_period_end";
      }
      user = { status, plan: event.plan };
    } else if (event.type === "deleted") {
      // Re-fetch logic: check if customer has active subscriptions
      if (activeSubs.length > 0) {
        console.log(
          `  → Ignoring delete of ${event.sub}: customer has active sub`,
        );
        continue;
      }
      user = { status: "deleted", plan: null };
    } else if (event.type === "invoice.paid") {
      // Re-fetch logic: check if subscription is terminal
      const liveStatus = stripeState[event.sub];
      const isTerminal =
        liveStatus === "canceled" || liveStatus === "incomplete_expired";

      if (isTerminal) {
        console.log(
          `  → Ignoring invoice.paid for terminal sub ${event.sub}`,
        );
        continue;
      }
      user = { status: "active", plan: event.plan };
    }
  }

  const passed =
    user.status === expected.status && user.plan === expected.plan;
  return { user, passed };
}

console.log("🧪 Webhook Re-fetch Simulation\n");

for (const [key, scenario] of Object.entries(scenarios)) {
  const { user, passed } = simulate(scenario);
  const status = passed ? "✅" : "❌";
  console.log(
    `${status} Scenario ${key}: ${scenario.name}`,
  );
  console.log(
    `   Result: ${JSON.stringify(user)} | Expected: ${JSON.stringify(scenario.expected)}`,
  );
  if (!passed) {
    console.log(`   MISMATCH!`);
  }
  console.log();
}
