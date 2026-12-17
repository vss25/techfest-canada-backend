import AbandonedCart from "../models/AbandonedCart.js";
import { cleanCartId, convertedFilter } from "./abandonedCarts.js";

/* Abandoned carts, the order side (Dec 16 2026; rules in services/abandonedCarts.js, the website's saves in
   routes/abandonedCarts.js). Both are extras on a checkout: neither ever throws or holds an order up. */

/** The buyer pressed Pay (routes/orders.js, after the order is written). Never throws. */
export async function noteCheckoutStarted(order) {
  try {
    const cartId = cleanCartId(order?.cartId);
    if (!cartId) return;
    const email = String(order.booker?.email || "");
    await AbandonedCart.updateOne(
      { cartId, converted: { $ne: true } },
      {
        $set: {
          step: "payment", orderId: String(order._id), lastSeenAt: new Date(),
          ...(email ? { "booker.email": email, hasContact: true } : {}),
          ...(order.booker?.name ? { "booker.name": String(order.booker.name).slice(0, 120) } : {}),
        },
      },
    );
  } catch (err) {
    console.error("CART CHECKOUT NOTE ERROR:", err?.message || err);
  }
}

/** The order was paid or fulfilled (services/orderFulfilment.js): its carts leave the list. Never throws. */
export async function markCartConverted(order) {
  try {
    const filter = convertedFilter(order);
    if (!filter) return 0;
    const r = await AbandonedCart.updateMany(filter, { $set: { converted: true, convertedAt: new Date(), orderId: String(order._id) } });
    return r.modifiedCount || 0;
  } catch (err) {
    console.error("CART CONVERTED ERROR:", err?.message || err);
    return 0;
  }
}
