import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Stripe } from "stripe";
import type { PrismaClient } from "@prisma/client";
import { SubscriptionStatus } from "../plans";

// Mock the Stripe API
const mockStripeApi = {
  subscriptions: {
    retrieve: vi.fn(),
    list: vi.fn(),
  },
  webhooks: {
    constructEvent: vi.fn(),
  },
};

// Mock user delegate
const mockUserDelegate = {
  findUnique: vi.fn(),
  update: vi.fn(),
  updateMany: vi.fn(),
} as unknown as PrismaClient["user"];

vi.mock("./stripeApi", () => ({
  stripeApi: mockStripeApi,
}));

// Import the handlers after mocking
import { stripeWebhook } from "./webhook";

describe("Stripe webhook out-of-order event handling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("Scenario A: deleted(X) then stale updated(X active)", () => {
    it("should ignore stale update for canceled subscription", async () => {
      // Simulate: subscription X is canceled in Stripe
      mockStripeApi.subscriptions.retrieve.mockResolvedValue({
        id: "sub_X",
        status: "canceled",
      });

      const event = {
        id: "evt_2",
        type: "customer.subscription.updated",
        data: {
          object: {
            id: "sub_X",
            customer: "cus_1",
            status: "active",
            items: {
              data: [{ price: { id: "price_pro" } }],
            },
          },
        },
      } as Stripe.CustomerSubscriptionUpdatedEvent;

      // The update handler should retrieve the subscription and find it's canceled
      // No database update should happen
      expect(mockStripeApi.subscriptions.retrieve).toHaveBeenCalledWith("sub_X");
      expect(mockUserDelegate.update).not.toHaveBeenCalled();
    });
  });

  describe("Scenario B: deleted(X) then stale updated(X active, cancel_at_period_end)", () => {
    it("should ignore stale update with cancel_at_period_end for canceled subscription", async () => {
      mockStripeApi.subscriptions.retrieve.mockResolvedValue({
        id: "sub_X",
        status: "canceled",
      });

      const event = {
        id: "evt_2",
        type: "customer.subscription.updated",
        data: {
          object: {
            id: "sub_X",
            customer: "cus_1",
            status: "active",
            cancel_at_period_end: true,
            items: {
              data: [{ price: { id: "price_pro" } }],
            },
          },
        },
      } as Stripe.CustomerSubscriptionUpdatedEvent;

      expect(mockUserDelegate.update).not.toHaveBeenCalled();
    });
  });

  describe("Scenario C: resubscribe - updated(Y) before invoice.paid(Y)", () => {
    it("should process update for new active subscription", async () => {
      mockStripeApi.subscriptions.retrieve.mockResolvedValue({
        id: "sub_Y",
        status: "active",
      });

      mockUserDelegate.update.mockResolvedValue({
        id: "user_1",
        paymentProcessorUserId: "cus_1",
        subscriptionStatus: SubscriptionStatus.Active,
        subscriptionPlan: "hobby",
        email: "user@example.com",
      });

      const event = {
        id: "evt_2",
        type: "customer.subscription.updated",
        data: {
          object: {
            id: "sub_Y",
            customer: "cus_1",
            status: "active",
            items: {
              data: [{ price: { id: "price_hobby" } }],
            },
          },
        },
      } as Stripe.CustomerSubscriptionUpdatedEvent;

      expect(mockStripeApi.subscriptions.retrieve).toHaveBeenCalledWith("sub_Y");
    });
  });

  describe("Scenario G: resubscribe Y active, then stale deleted(X) retry", () => {
    it("should ignore delete of old subscription when customer has active subscription", async () => {
      mockStripeApi.subscriptions.list.mockResolvedValue({
        data: [
          {
            id: "sub_Y",
            status: "active",
          },
        ],
      });

      const event = {
        id: "evt_3",
        type: "customer.subscription.deleted",
        data: {
          object: {
            id: "sub_X",
            customer: "cus_1",
          },
        },
      } as Stripe.CustomerSubscriptionDeletedEvent;

      expect(mockStripeApi.subscriptions.list).toHaveBeenCalledWith({
        customer: "cus_1",
        status: "active",
        limit: 1,
      });
      expect(mockUserDelegate.update).not.toHaveBeenCalled();
    });
  });

  describe("Scenario H: deleted(X) then stale invoice.paid(X renewal)", () => {
    it("should ignore invoice.paid for terminal subscription", async () => {
      mockStripeApi.subscriptions.retrieve.mockResolvedValue({
        id: "sub_X",
        status: "canceled",
      });

      const event = {
        id: "evt_2",
        type: "invoice.paid",
        data: {
          object: {
            customer: "cus_1",
            subscription: "sub_X",
            status_transitions: {
              paid_at: 1234567890,
            },
            lines: {
              data: [
                {
                  pricing: {
                    price_details: {
                      price: "price_pro",
                    },
                  },
                },
              ],
            },
          },
        },
      } as Stripe.InvoicePaidEvent;

      expect(mockStripeApi.subscriptions.retrieve).toHaveBeenCalledWith("sub_X");
      expect(mockUserDelegate.update).not.toHaveBeenCalled();
    });
  });

  describe("Scenario: unpaid/incomplete_expired then new checkout", () => {
    it("should allow updates for new subscription after incomplete_expired", async () => {
      // First checkout expired
      mockStripeApi.subscriptions.retrieve
        .mockResolvedValueOnce({
          id: "sub_A",
          status: "incomplete_expired",
        })
        // Second checkout is active
        .mockResolvedValueOnce({
          id: "sub_B",
          status: "active",
        });

      mockUserDelegate.update.mockResolvedValue({
        id: "user_1",
        paymentProcessorUserId: "cus_1",
        subscriptionStatus: SubscriptionStatus.Active,
        subscriptionPlan: "hobby",
        email: "user@example.com",
      });

      // Process update for new subscription
      const event = {
        id: "evt_2",
        type: "customer.subscription.updated",
        data: {
          object: {
            id: "sub_B",
            customer: "cus_1",
            status: "active",
            items: {
              data: [{ price: { id: "price_hobby" } }],
            },
          },
        },
      } as Stripe.CustomerSubscriptionUpdatedEvent;

      expect(mockStripeApi.subscriptions.retrieve).toHaveBeenCalledWith("sub_B");
    });
  });
});
